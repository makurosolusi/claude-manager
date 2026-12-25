import { describe, expect, test } from "bun:test";
import type { ConnTestResult } from "../src/claude/connections.types.ts";
import { mapLine } from "../src/host/chat.events.ts";
import { ConnectionRecheck } from "../src/host/connection.recheck.ts";
import { GOES_ON } from "../src/host/turn.error.classify.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";
import { scene, T0, TOKENS } from "./connection.scene.fixture.ts";

// A brief 429 is not an empty quota: what stays on the connection, what moves, and for how long the entry is marked.

const retry = (attempt: number, delayMs: number) => ({ type: "retry", attempt, max: 10, delayMs, error: "rate_limit", status: 429 });
/** The proxy's refusal as Claude Code writes it: a synthetic assistant message, no retry before it. */
const refusal = (used: number, inFlight: number, resets: number) => mapLine({
  type: "assistant", isApiErrorMessage: true, error: "rate_limit", session_id: "s", parent_tool_use_id: null,
  message: { id: "x", model: "<synthetic>", content: [{ type: "text", text: `API Error: 429 Token quota exceeded (used: ${used}, in-flight: ${inFlight}, limit: 4000000). Resets in ${resets}s.` }] },
})!;
const reading = (status: string) => mapLine({ type: "rate_limit_event", rate_limit_info: { rateLimitType: "five_hour", status, resetsAt: (T0 + 3 * 3_600_000) / 1000 } })!;
const final = { type: "message", msgId: "x", text: "API Error: 429 slow down", toolUses: [], error: "rate_limit" };
const end = (uuid: string, isError = true) => ({ type: "turn_end", subtype: "success", isError, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: uuid });
const two = () => memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
const at = (secs: number) => new Date(T0 + secs * 1000).toISOString();

describe("429 retries without quota numbers", () => {
  test("short retries then success: no mark, no move", async () => {
    const port = two();
    const s = scene(port, 1);
    for (const [n, ms] of [[1, 600], [2, 1100], [3, 2400]] as const) s.ev("m0", retry(n, ms));
    s.ev("m0", end("turn-m0", false));
    await s.advance(120_000);
    expect([port.marks, s.calls, s.announced]).toEqual([[], [], []]);
    expect(s.notes.filter((l) => l.includes("429 on A")).length).toBe(3);
    expect(s.notes[0]).toBe("manager m0: 429 on A: attempt 1, delay 600 ms, reset time no: stay");
  });

  test("a delay over 60 s moves at once; so does a wait that adds up past 60 s", async () => {
    const port = two();
    scene(port, 1).ev("m0", retry(1, 61_000));
    expect(port.marks).toEqual([{ id: "a", failure: { kind: "rate_limit", retryDelayMs: 61_000 } }]);
    const slow = two();
    const s = scene(slow, 1);
    s.ev("m0", retry(1, 20_000));
    s.clock.t += 45_000;
    expect(slow.marks).toEqual([]);
    s.ev("m0", retry(2, 20_000));
    await s.flush();
    expect(slow.marks.map((m) => m.id)).toEqual(["a"]);
    expect(s.turns.get("m0")?.error?.message).toBe("A sedang membatasi permintaan, sementara pakai koneksi B.");
    expect(s.announced[0]).toMatchObject({ busy: true });
  });

  test("the spell restarts when the earlier request got through; a helper's line neither starts nor ends it", async () => {
    const good = { type: "message", msgId: "y", text: "ok", toolUses: [] };
    const result = { type: "tool_result", toolUseId: "t", isError: false, preview: "" };
    const helper = { type: "worker", parentToolUseId: "p", kind: "message" };
    for (const [through, attempt] of [[good, 2], [result, 2], [null, 1]] as const) {
      const port = two();
      const s = scene(port, 1);
      s.ev("m0", retry(1, 600));
      if (through) s.ev("m0", through);
      s.clock.t += 61_000;
      s.ev("m0", retry(attempt, 600));
      await s.flush();
      expect([port.marks, s.calls]).toEqual([[], []]);
    }
    const stuck = two();
    const s = scene(stuck, 1);
    s.ev("m0", helper);
    s.ev("m0", retry(1, 600));
    s.ev("m0", helper);
    s.clock.t += 61_000;
    s.ev("m0", retry(2, 600));
    await s.flush();
    expect(stuck.marks.map((m) => m.id)).toEqual(["a"]);
  });

  test("retries used up (the final message after them) moves", () => {
    const port = two();
    const s = scene(port, 1);
    s.ev("m0", retry(1, 600));
    s.ev("m0", final);
    expect(port.marks.map((m) => m.id)).toEqual(["a"]);
  });

  test("a rejected reading gives the reset time; an allowed one does not", () => {
    const rejected = two();
    const a = scene(rejected, 1);
    a.ev("m0", reading("rejected"));
    a.ev("m0", retry(1, 600));
    expect(rejected.marks[0]!.failure).toEqual({ kind: "rate_limit", resetsAt: at(3 * 3600), retryDelayMs: 600 });
    const allowed = two();
    const b = scene(allowed, 1);
    b.ev("m0", reading("allowed"));
    b.ev("m0", retry(1, 600));
    expect(allowed.marks).toEqual([]);
    b.ev("m0", retry(2, 90_000));
    expect(allowed.marks[0]!.failure).toEqual({ kind: "rate_limit", retryDelayMs: 90_000 });
  });
});

describe("the proxy's quota refusal", () => {
  test("78% used with 900k in flight: stays, sends the same turn again after 15, 30 and 60 s, then moves without calling it used up", async () => {
    const port = two();
    const s = scene(port, 1);
    let uuid = "turn-m0";
    for (const wait of [15_000, 30_000, 60_000]) {
      s.ev("m0", refusal(3_134_000, 899_500, 3000));
      s.ev("m0", end(uuid));
      expect([port.marks, s.turns.get("m0")?.error?.retrying]).toEqual([[], true]);
      const before = s.calls.length;
      await s.advance(wait - 1);
      expect(s.calls.length).toBe(before);
      await s.advance(wait * 0.2 + 1); // the jitter
      expect(s.calls.at(-1)).toBe("resend m0");
      uuid = s.resent.get("m0")!;
      s.recs[0]!.pid = 1;
      s.f.onEvent({ type: "ev", managerId: "m0", ev: { type: "lifecycle", commandUuid: uuid, state: "started" } });
    }
    s.ev("m0", refusal(3_134_000, 899_500, 3000));
    await s.flush();
    expect(port.marks).toEqual([{ id: "a", failure: { kind: "rate_limit" } }]);
    expect(s.announced[0]).toMatchObject({ busy: true });
    expect(port.quotas.at(-1)).toMatchObject({ id: "a", quota: { used: 3_134_000, inFlight: 899_500, limit: 4_000_000, resetsAt: expect.any(String) } });
  });

  test("two error messages for one refused turn are one resend", async () => {
    const port = two();
    const s = scene(port, 1);
    s.ev("m0", refusal(3_000_000, 1_100_000, 3000));
    s.ev("m0", refusal(3_000_000, 1_100_000, 3000));
    s.ev("m0", end("turn-m0"));
    await s.advance(15_000 * 1.2);
    expect(s.calls).toEqual(["resend m0"]);
  });

  test("97% used: moves at once, marked until the real reset, and the notice says how much", async () => {
    const port = two();
    const s = scene(port, 1);
    s.ev("m0", refusal(3_880_000, 130_000, 3133));
    await s.flush();
    expect(port.marks).toEqual([{ id: "a", failure: { kind: "rate_limit", resetsAt: at(3133), quota: true } }]);
    expect(s.turns.get("m0")?.error?.message).toStartWith("97% kuota A sudah terpakai");
    expect(s.announced[0]).toMatchObject({ usedPct: 97 });
  });

  test("a negative reset is no reset time", () => {
    const port = two();
    scene(port, 1).ev("m0", refusal(3_900_000, 0, -13254));
    expect(port.marks).toEqual([{ id: "a", failure: { kind: "rate_limit" } }]);
  });

  test("model text with the same words is not read", async () => {
    const port = two();
    const s = scene(port, 1);
    s.ev("m0", { type: "message", msgId: "m", model: "claude-x", toolUses: [], text: "Token quota exceeded (used: 4000000, in-flight: 0, limit: 4000000). Resets in 60s." });
    await s.flush();
    expect([port.marks, port.quotas]).toEqual([[], []]);
  });

  test("a turn that already did work is not run twice: it gets the go-on note", async () => {
    const port = two();
    const s = scene(port, 1);
    s.ev("m0", { type: "message", msgId: "t", text: "", toolUses: [{ id: "tu1", name: "Bash", input: null }] });
    s.ev("m0", refusal(3_000_000, 1_100_000, 3000));
    s.ev("m0", end("turn-m0"));
    expect(s.turns.get("m0")?.error?.message).toContain(GOES_ON);
    await s.advance(120_000);
    expect(s.calls).toEqual(["note m0"]);
    expect(port.marks).toEqual([]);
  });
});

describe("the automatic check on a quota mark", () => {
  test("spends no call before the reset, so nothing comes back early", async () => {
    const port = two();
    const calls: string[] = [];
    let now = T0;
    const recheck = new ConnectionRecheck({
      port, probe: async (e) => (calls.push(e.id), { ok: true, message: "", fp: null, latencyMs: 1, errorClass: null } satisfies ConnTestResult),
      onOk: () => calls.push("onOk"), parked: () => true, log: () => undefined, now: () => now,
    });
    port.mark(port.entries[0]!, { kind: "rate_limit", resetsAt: at(3000), quota: true }, new Date(now));
    for (let i = 0; i < 20; i++) (await recheck.tick(), (now += 60_000));
    await recheck.ownerChanged();
    expect(calls).toEqual([]);
    expect(port.health(port.entries[0]!, new Date(now)).status).toBe("exhausted");
    port.result(port.entries[0]!, { ok: true }, new Date(now), true); // the owner's Test
    expect(port.health(port.entries[0]!, new Date(now)).status).toBe("ok");
  });

  test("another chat's good turn keeps the mark, so nobody goes back before the reset", async () => {
    const port = two();
    const s = scene(port, 2);
    const a = () => port.health(port.entries[0]!, new Date(s.clock.t)).status;
    s.ev("m0", refusal(3_880_000, 130_000, 3133));
    await s.flush();
    await s.advance(3000);
    await s.finishAll();
    s.ev("m1", end("turn-m1", false)); // m1's small turn still fits on A
    await s.flush();
    expect([a(), s.recs[0]!.conn?.id]).toEqual(["exhausted", "b"]);
    const back: string[] = [];
    const recheck = new ConnectionRecheck({
      port, probe: async () => ({ ok: true, message: "", fp: null, latencyMs: 1, errorClass: null }), onOk: (e) => back.push(e.id), log: () => undefined, now: () => s.clock.t,
    });
    await recheck.tick();
    expect(back).toEqual([]);
    await s.advance(3133_000);
    await recheck.tick();
    expect([a(), back]).toEqual(["ok", ["a"]]); // onOk is what takes the chats back
  });
});

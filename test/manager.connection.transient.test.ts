import { describe, expect, test } from "bun:test";
import type { ConnTestResult } from "../src/claude/connections.types.ts";
import { TURN_RETRY_DELAY_MS } from "../src/host/connection.turns.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";
import { r401, scene, TOKENS } from "./connection.scene.fixture.ts";

// Transient failures (5xx, network) against the fake provider: a short retry on the same connection first, then another
// token, a park only when nothing answers, and a resume by itself once one does. A network error never marks.

const MIN = 60_000;
const overloaded = { type: "retry", attempt: 1, max: 10, delayMs: 1000, error: "overloaded_error", status: 529 };
const end = (uuid: string, ok: boolean, text = "") => ({ type: "turn_end", subtype: ok ? "success" : "error", isError: !ok, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: uuid, ...(ok ? {} : { error: { text, errors: [text] } }) });
const answer = (errorClass: ConnTestResult["errorClass"]): ConnTestResult => ({ ok: errorClass === null, message: "", fp: null, latencyMs: 1, errorClass });

type Scene = ReturnType<typeof scene>;
/** `m0`'s turn fails with `fail`, the host resends it once on the same connection, and that resend's own result is `then`. */
async function failThenResend(s: Scene, fail: object[], then: "ok" | "fail", text = "") {
  for (const e of fail) s.ev("m0", e);
  s.ev("m0", end("turn-m0", false, text));
  await s.advance(TURN_RETRY_DELAY_MS);
  await s.finishAll();
  for (const e of then === "fail" ? fail : []) s.ev("m0", e);
  s.ev("m0", end(s.resent.get("m0")!, then === "ok", text));
  await s.flush();
}

describe("transient failures heal by themselves", () => {
  test("a 5xx once, then ok on the same connection: no switch, nothing marked", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1);
    await failThenResend(s, [overloaded], "ok");
    expect(s.calls).toEqual(["resend m0"]);
    expect([port.marks, port.current, s.turns.get("m0")?.ok]).toEqual([[], null, true]);
  });

  test("a 5xx that repeats after the resend moves the turn to the second connection; a second spell marks the first", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1);
    await failThenResend(s, [overloaded], "fail");
    expect(port.marks).toEqual([]); // one spell: a hypothesis, not a mark
    expect(s.turns.get("m0")?.error).toMatchObject({ class: "server", retrying: true, message: "A sedang tidak terjangkau, sementara pakai koneksi B." });
    expect(s.announced.map((e) => [e.kind, e.cause, e.from?.id, e.to?.id])).toEqual([["switch", "5xx", "a", "b"]]);
    await s.advance(3000);
    await s.finishAll();
    expect(s.calls).toEqual(["resend m0", "stop m0 connection", "resend m0"]);
    expect([port.current, s.recs[0]!.conn?.id]).toEqual(["b", "b"]);
    Object.assign(s.recs[0]!, { conn: { ...s.recs[0]!.conn!, id: "a" } }); // back on A, which fails the same way again
    port.current = "a";
    await failThenResend(s, [overloaded], "fail");
    expect(port.marks).toEqual([{ id: "a", failure: { kind: "server" } }]);
    expect(port.health(port.entries[0]!, new Date(s.clock.t)).status).toBe("exhausted");
  });

  test("a network error on every connection: parked, never marked, and resumed by itself once the network is back", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    let up = false;
    let probes = 0;
    const s = scene(port, 1, { probe: async () => (probes++, answer(up ? null : "network")) });
    await failThenResend(s, [], "fail", "fetch failed: ECONNRESET");
    expect(s.turns.get("m0")?.error?.message).toBe("No other Claude connection answers; this chat resumes by itself when one answers");
    expect(s.calls).toEqual(["resend m0", "stop m0 connection"]);
    await s.advance(MIN); // the park looks again: one real call, still down
    await s.flush();
    expect([probes, s.calls.length]).toEqual([1, 2]);
    up = true;
    await s.advance(2 * MIN); // backed off to 2 min: the call goes through
    await s.flush();
    await s.advance(3000);
    expect(probes).toBe(2);
    expect(s.calls).toEqual(["resend m0", "stop m0 connection", "resend m0"]);
    expect(port.marks).toEqual([]);
  });

  test("a 5xx after side-effect tools is never resent, but the chat moves to a healthy connection with a note", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1);
    s.ev("m0", { type: "user", uuid: "turn-m0", text: "deploy" });
    s.ev("m0", { type: "message", msgId: "t", text: "", toolUses: [{ id: "u1", name: "Bash", input: { command: "make deploy" } }] });
    s.ev("m0", overloaded);
    s.ev("m0", end("turn-m0", false));
    await s.flush();
    expect(s.calls).toEqual(["stop m0 connection"]); // no same-connection resend
    await s.advance(3000);
    expect(s.calls).toEqual(["stop m0 connection", "note m0"]); // the note on B, not the turn again
    expect(port.current).toBe("b");
    expect(s.recs[0]!.note).toBe("[claude-manager] Connection A was failing; switched to B. Check your last step, then continue.");
  });

  test("a good turn on another chat heals the outage: the resume is announced once, a later good turn adds nothing", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 2);
    await failThenResend(s, [], "fail", "fetch failed: ECONNRESET");
    expect(s.announced.map((e) => e.kind)).toEqual(["all-exhausted"]);
    s.ev("m1", end("turn-m1", true)); // m1 still runs on A and gets through
    await s.advance(3000);
    expect(s.announced.map((e) => [e.kind, e.to?.id ?? null, e.managers])).toEqual([["all-exhausted", null, ["m0", "m1"]], ["back-to-primary", "a", ["m0"]]]); // all out names who ran on A then
    expect(s.calls).toEqual(["resend m0", "stop m0 connection", "resend m0"]);
    s.ev("m1", end("turn-m1", true));
    await s.flush();
    expect(s.announced).toHaveLength(2);
  });

  test("a login-only setup parked after a network error resumes by itself once the login answers", async () => {
    const port = memPort([{ id: "login", name: "Login", kind: "login", tokenSetAt: "" }]);
    let up = false;
    const s = scene(port, 1, { probe: async () => answer(up ? null : "network") });
    await failThenResend(s, [], "fail", "fetch failed: ECONNRESET");
    expect(s.calls).toEqual(["resend m0", "stop m0 connection"]);
    up = true;
    await s.advance(MIN);
    await s.flush();
    await s.advance(3000);
    expect(s.calls).toEqual(["resend m0", "stop m0 connection", "resend m0"]);
  });

  test("a 401 whose check hits a network error leaves no mark; the chat moves to another token", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1, { probe: async () => answer("network") });
    s.ev("m0", r401);
    await s.flush();
    expect(port.marks).toEqual([]);
    expect(port.current).toBe("b");
    expect(s.turns.get("m0")?.error?.message).toBe("Token A ditolak; sementara pakai koneksi B. Ganti token di Settings › Claude.");
  });
});

import { describe, expect, test } from "bun:test";
import { classify } from "../src/claude/connection.check.ts";
import type { ConnTestResult } from "../src/claude/connections.types.ts";
import { mapLine, type UiEvent } from "../src/host/chat.events.ts";
import { avoidWithoutVision, capKey } from "../src/host/connection.caps.ts";
import { failureOf } from "../src/host/connection.failure.ts";
import { ConnectionRecheck } from "../src/host/connection.recheck.ts";
import { connectionFacts } from "../src/host/connection.views.ts";
import { connectionHealth } from "../src/host/health.ts";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";
import { r429, scene, T0, TOKENS } from "./connection.scene.fixture.ts";

// The owner's 2026-12-23 outage: Default hit its limit, the next connection had no balance left (HTTP 402), and nothing
// moved, waited or came back by itself. The lines below have the shape Claude Code really wrote.

const MIN = 60_000;
const said = (status: number, words: string) => `API Error: ${status} ${words} (request_id: 7c0f0000-aaaa-bbbb)`; // test-only
const line = (status: number, words = "Insufficient Balance", extra: object = {}) => // test-only
  ({ type: "assistant", message: { id: "x", model: "<synthetic>", content: [{ type: "text", text: said(status, words) }] }, error: "unknown", isApiErrorMessage: true, apiErrorStatus: status, session_id: "s", parent_tool_use_id: null, ...extra });
const ev = (status: number, extra: object = {}): UiEvent => mapLine(line(status, "Insufficient Balance", extra))!;
const r402 = ev(402);
const end = (o: object = {}) => ({ type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null, ...o });
const failedEnd = end({ isError: true, userMessageUuid: "turn-m0", error: { text: said(402, "Insufficient Balance"), errors: [] } });
const accepted = { type: "user", uuid: "turn-m0", text: "hi" };
const limited = (iso: string) => ({ type: "rate_limit", window: "five_hour", resetsAt: iso, rejected: true });
const RESET = new Date(T0 + 10 * MIN).toISOString();
const answer = (ok: boolean, errorClass: ConnTestResult["errorClass"] = null): ConnTestResult => ({ ok, message: "", fp: null, latencyMs: 1, errorClass });
const two = () => memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
/** The chat on A hits its limit and runs on B. */
async function onB(port = two(), o: Parameters<typeof scene>[2] = {}) {
  const s = scene(port, 1, o);
  s.ev("m0", accepted);
  s.ev("m0", limited(RESET));
  s.ev("m0", r429);
  await s.flush();
  await s.advance(3000);
  await s.finishAll();
  s.calls.length = 0;
  return { s, port };
}
const status = (port: ReturnType<typeof two>, id: string, t: number) => port.health(port.entries.find((e) => e.id === id)!, new Date(t)).status;

describe("an HTTP status Claude Code only writes on the message", () => {
  test("402 is billing; 401, 403 and 429 count too; 5xx and 529 are left to the resend", () => {
    expect(failureOf(r402)).toEqual({ failure: { kind: "billing" }, cause: "billing" });
    expect([401, 403, 429].map((n) => failureOf(ev(n))?.cause)).toEqual(["401", "403", "429"]);
    expect([500, 529, 400].map((n) => failureOf(ev(n)))).toEqual([null, null, null]);
    expect(failureOf({ type: "retry", attempt: 1, max: 1, delayMs: 0, error: "unknown", status: 402 })).toEqual({ failure: { kind: "billing" }, cause: "billing" });
  });

  test("without the status field only the CLI's own prefix on an error message counts, never the words", () => {
    const bare = (text: string, error?: string) => failureOf(mapLine({ type: "assistant", message: { id: "x", content: [{ type: "text", text }] }, ...(error ? { error } : {}), parent_tool_use_id: null })!);
    expect(bare(said(402, "Insufficient Balance"), "unknown")?.cause).toBe("billing");
    expect(bare(said(402, "Insufficient Balance"))).toBeNull(); // the model quoting it: no error
    expect(bare("Insufficient Balance", "unknown")).toBeNull();
    expect(bare("I saw API Error: 402 in the log", "unknown")).toBeNull();
  });

  test("a check that ends in 402 is billing, not unknown", () => {
    expect(classify(said(402, "Insufficient Balance"))).toBe("billing");
    expect(classify(said(402, "You have insufficient quota"))).toBe("billing");
    expect(classify(said(429, "quota exceeded"))).toBe("rate_limit");
  });
});

describe("the connection in use has no balance left", () => {
  test("marked, recorded and moved to the next usable entry, once; the retry count ends and the error names who failed", async () => {
    const port = two();
    const s = scene(port, 1);
    s.ev("m0", accepted);
    s.ev("m0", r402);
    s.ev("m0", failedEnd);
    await s.flush();
    expect(port.marks).toEqual([{ id: "a", failure: { kind: "billing" } }]);
    expect(port.results).toEqual([{ id: "a", ok: false }]); // the Connections row says so, with the time
    expect(s.announced.map((e) => [e.kind, e.cause, e.to?.id])).toEqual([["dead", "billing", "b"]]);
    expect(s.turns.get("m0")?.error).toMatchObject({ class: "billing", retrying: true, conn: "A", message: "Saldo A habis, sementara pakai koneksi B. A dicek lagi otomatis." });
    await s.advance(3000);
    await s.finishAll();
    expect(s.calls).toEqual(["stop m0 connection", "note m0"]); // its turn had started: a note, never the turn again
    expect(s.recs[0]!.note).toBe("[claude-manager] Connection A was out of balance; switched to B. Check your last step, then continue.");
    await s.advance(60 * MIN);
    expect(s.calls).toHaveLength(2);
  });

  test("a turn that already changed something is never run again, only the note goes on", async () => {
    const s = scene(two(), 1);
    s.ev("m0", accepted);
    s.ev("m0", { type: "message", msgId: "m", text: "", toolUses: [{ id: "t", name: "Bash", input: { command: "git push" } }] });
    s.ev("m0", r402);
    s.ev("m0", failedEnd);
    await s.flush();
    await s.advance(3000);
    await s.finishAll();
    await s.advance(60 * MIN);
    expect(s.calls).toEqual(["stop m0 connection", "note m0"]);
  });

  test("the other entry is at its limit: the chat waits and comes back by itself at the reset", async () => {
    const { s, port } = await onB();
    s.ev("m0", accepted);
    s.ev("m0", r402);
    await s.flush();
    expect(status(port, "b", s.clock.t)).toBe("dead");
    expect(s.turns.get("m0")?.error?.message).toMatch(/^The balance of B is empty\. This chat waits and goes on by itself at about \d\d:\d\d$/);
    expect(s.turns.get("m0")?.error).toMatchObject({ class: "billing", conn: "B" });
    await s.advance(5 * MIN);
    expect(s.calls).toEqual(["stop m0 connection"]);
    await s.advance(5 * MIN);
    await s.advance(3000);
    await s.finishAll();
    expect(s.calls).toEqual(["stop m0 connection", "note m0"]);
    expect([port.current, s.recs[0]!.conn?.id]).toEqual(["a", "a"]);
  });

  test("no usable entry at all: it waits, and goes on when a check finds the balance topped up", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 1);
    let ok = false;
    const recheck = new ConnectionRecheck({ port, probe: async () => answer(ok, "billing"), onOk: () => void s.f.release(false), parked: () => s.f.waiting > 0, log: () => undefined, now: () => s.clock.t });
    s.ev("m0", accepted);
    s.ev("m0", r402);
    await s.flush();
    expect(connectionHealth(s.recs[0]!, connectionFacts(port, s.recs[0]!, new Date(T0))).map((w) => w.message)).toEqual(["The balance of A is empty; this chat waits and goes on by itself when a connection works again."]);
    expect(s.turns.get("m0")?.error?.message).toBe("The balance of A is empty. This chat waits and goes on by itself when a connection works again");
    for (let i = 0; i < 4; i++) (await recheck.tick(), await s.advance(MIN));
    expect(s.calls).toEqual(["stop m0 connection"]);
    ok = true;
    for (let i = 0; i < 6; i++) (await recheck.tick(), await s.advance(MIN));
    expect(s.calls).toEqual(["stop m0 connection", "note m0"]);
  });
});

describe("a limit that frees up before its time", () => {
  /** Both entries out (A limited for 10 hours, B limited too), the chat parked or not. */
  async function out(parked: boolean) {
    const port = two();
    const s = scene(port, 1);
    const probed: string[] = [];
    let ok = false;
    const recheck = new ConnectionRecheck({
      port, probe: async (e) => (probed.push(e.id), answer(ok && e.id === "a", "rate_limit")), onOk: () => void s.f.release(false), parked: () => s.f.waiting > 0, log: () => undefined, now: () => s.clock.t,
    });
    const late = new Date(T0 + 600 * MIN).toISOString();
    port.mark(port.entries[1]!, { kind: "rate_limit", resetsAt: late }, new Date(T0));
    if (parked) {
      s.ev("m0", accepted);
      s.ev("m0", limited(late));
      s.ev("m0", r429);
    } else port.mark(port.entries[0]!, { kind: "rate_limit", resetsAt: late }, new Date(T0));
    await s.flush();
    const minutes = async (n: number) => { for (let i = 0; i < n; i++) (await recheck.tick(), await s.advance(MIN)); };
    return { s, port, probed, minutes, open: () => void (ok = true) };
  }

  test("while a chat waits, each limited entry is checked after 1, 2, 5, then every 10 min, and an ok brings it back", async () => {
    const w = await out(true);
    await w.minutes(20);
    expect(w.probed.filter((id) => id === "a")).toHaveLength(4); // at 1, 3, 8 and 18 min
    expect(w.s.calls).toEqual(["stop m0 connection"]);
    expect(status(w.port, "a", w.s.clock.t)).toBe("exhausted"); // a failed check never moves the reset time
    w.open();
    await w.minutes(10);
    expect(w.s.calls).toEqual(["stop m0 connection", "note m0"]);
    expect(w.port.current).toBe("a");
  });

  test("nothing waits: no check before the reset time", async () => {
    const w = await out(false);
    await w.minutes(30);
    expect(w.probed).toEqual([]);
  });

  test("a check that finds a limited entry without balance marks it so", async () => {
    const port = two();
    const recheck = new ConnectionRecheck({ port, probe: async () => answer(false, "billing"), onOk: () => undefined, log: () => undefined, now: () => T0 });
    port.mark(port.entries[0]!, { kind: "rate_limit" }, new Date(T0));
    await recheck.ownerChanged();
    expect(port.marks.map((m) => m.failure.kind)).toEqual(["rate_limit", "billing"]);
  });
});

describe("the owner's three entries: Default at its limit, deepseek without balance, openai fine", () => {
  const three = () => memPort([
    tokenEntry("default", "sk-unit-token-AA", { name: "Default" }), tokenEntry("deepseek", "sk-unit-token-BB", { name: "deepseek", baseUrl: "http://deepseek.invalid" }),
    tokenEntry("openai", "sk-unit-token-CC", { name: "openai", api: "openai", baseUrl: "http://openai.invalid/v1", models: { opus: "big" } }),
  ]);
  /** One failing turn on the entry in use, then the resume. */
  const fail = async (s: ReturnType<typeof scene>, e: object) => {
    s.ev("m0", accepted);
    s.ev("m0", e);
    s.ev("m0", failedEnd);
    await s.flush();
    await s.advance(3000);
    await s.finishAll();
  };
  const start = (port: ReturnType<typeof three>) => {
    // The chat's history holds pictures and openai sees none ("No images"): the real rule of manager.connection.ts.
    const openai = port.entries[2]!;
    const caps = { version: 1 as const, caps: { [capKey(openai, port.fp(openai), "opus", "big")]: { vision: false, at: T0 } } };
    const s = scene(port, 1, { extraAvoid: () => avoidWithoutVision(port, caps, "opus", new Date(s.clock.t)) ?? [] });
    s.ev("m0", limited(RESET));
    return s;
  };

  test("within seconds on openai, never parked, and back on Default at its reset", async () => {
    const port = three();
    const s = start(port);
    await fail(s, r429);
    expect(s.recs[0]!.conn?.id).toBe("deepseek");
    await fail(s, r402);
    expect(s.recs[0]!.conn?.id).toBe("openai");
    expect(s.clock.t - T0).toBeLessThan(10_000);
    expect(s.f.waiting).toBe(0);
    expect(s.announced.map((e) => [e.from?.name, e.to?.name])).toEqual([["Default", "deepseek"], ["deepseek", "openai"]]);
    s.ev("m0", end());
    expect(s.turns.get("m0")).toEqual({ ok: true });
    const oks: string[] = [];
    const recheck = new ConnectionRecheck({ port, probe: async (e) => answer(e.id === "default", "billing"), onOk: (e) => (oks.push(e.id), port.setCurrent(e.id)), parked: () => s.f.waiting > 0, log: () => undefined, now: () => s.clock.t });
    for (let i = 0; i < 12; i++) (await recheck.tick(), await s.advance(MIN));
    expect(oks).toEqual(["default"]); // connection.wiring.ts moves the chats up on it
  });

  test("openai fails too: the same turn ends in one wait, no second round", async () => {
    const port = three();
    const s = start(port);
    for (const e of [r429, r402, r402]) await fail(s, e);
    expect(s.f.waiting).toBe(1);
    expect(s.calls.filter((c) => c.startsWith("stop"))).toHaveLength(3);
    expect(s.announced.filter((e) => e.kind === "all-exhausted")).toHaveLength(1);
    port.health_.clear(); // every mark gone, the turn still fails everywhere: the switch cap ends it
    s.f.release(true);
    await s.advance(3000);
    await s.finishAll();
    for (let i = 0; i < 6 && s.recs[0]!.pid !== null; i++) (port.health_.clear(), await fail(s, r402));
    expect(s.f.waiting).toBe(1);
    expect(s.calls.filter((c) => c.startsWith("stop")).length).toBeLessThanOrEqual(5);
  });
});

describe("a worker the empty balance killed", () => {
  const registry = () => new WorkerRegistry({ managerId: "m1", now: () => T0, writeUnsafe: () => undefined, transcriptOf: () => null });
  const launch = (r: WorkerRegistry, id: string, description: string) => {
    r.onEvent({ type: "message", msgId: id, text: "", toolUses: [{ id, name: "Agent", input: { subagent_type: "coder", description, prompt: description, run_in_background: true } }] });
    r.onEvent({ type: "task", phase: "started", taskId: `k-${id}`, toolUseId: id, agentId: `k-${id}` });
  };
  const done = (id: string, st: "failed" | "completed", summary = "") => ({ type: "task", phase: "notification", taskId: `k-${id}`, toolUseId: id, status: st, summary }) as UiEvent;

  test("is named in the resume note like one an outage stopped, whichever way Claude Code reports it", () => {
    const r = registry();
    launch(r, "t1", "Fix the login");
    r.onEvent(mapLine(line(402, "Insufficient Balance", { parent_tool_use_id: "t1" }))!);
    r.onEvent(done("t1", "completed", "API Error: 402 Insufficient Balance"));
    launch(r, "t2", "Write the docs");
    r.onEvent(done("t2", "failed", `Agent "Write the docs" failed: ${said(402, "Insufficient Balance")}`));
    const next = registry();
    next.importCarried(r.exportCarried());
    const note = next.outageNote(T0);
    expect(note).toContain("coder: Fix the login: stopped by the outage: relaunch it or report it");
    expect(note).toContain("coder: Write the docs: stopped by the outage: relaunch it or report it");
  });

  test("one that went on after the error, or failed for its own reason, is not", () => {
    const r = registry();
    launch(r, "t1", "Fix the login");
    r.onEvent(mapLine(line(402, "Insufficient Balance", { parent_tool_use_id: "t1" }))!);
    r.onEvent({ type: "worker", parentToolUseId: "t1", kind: "assistant", toolUses: [{ id: "u", name: "Read", input: {} }] });
    r.onEvent(done("t1", "completed", "Fixed"));
    launch(r, "t2", "Write the docs");
    r.onEvent(done("t2", "failed", "Agent failed: the file does not exist"));
    expect(r.outageNote(T0)).toBe("");
    expect(r.list().map((w) => w.status)).toEqual(["completed", "failed"]);
  });
});

import { describe, expect, test } from "bun:test";
import type { ConnSwitchEvent } from "../src/claude/connections.types.ts";
import { ConnectionFailover, FAILOVER_CONCURRENCY } from "../src/host/connection.failover.ts";
import type { FailoverRegistry } from "../src/host/connection.types.ts";
import { failureOf } from "../src/host/connection.failure.ts";
import { connectionFacts } from "../src/host/connection.views.ts";
import { connectionHealth } from "../src/host/health.ts";
import type { ManagerRecord, TurnError } from "../src/host/host.types.ts";
import { memPort, tokenEntry, type MemPort } from "./connection.port.fixture.ts";

// The failover controller against a scripted registry and hand-driven timers (no processes).

const T0 = Date.parse("2026-12-12T10:00:00Z"); // test-only
const TOKENS = { a: "sk-unit-token-AA", b: "sk-unit-token-BB" }; // test-only

function scene(port: MemPort, n: number, o: { mode?: "chat" | "terminal"; source?: "list" | "env" | "settings:project" } = {}) {
  const clock = { t: T0 };
  const timers: { fn: () => void; at: number; live: boolean }[] = [];
  const recs: ManagerRecord[] = Array.from({ length: n }, (_, i) => ({
    id: `m${i}`, cwd: "/p", projectKey: "k", brainKey: "k", agent: "manager", mode: o.mode ?? "chat", pinned: true, status: "working", transcriptPath: "/t",
    createdAt: "x", lastEventAt: null, pid: 100 + i, exit: null, restarts: [],
    conn: { id: "a", name: "A", fp: port.fp(port.entries[0]!), source: o.source ?? "list", at: "x" },
  }));
  const calls: string[] = [];
  const turns = new Map<string, { ok: boolean; error?: TurnError }>();
  let inFlight = 0;
  let maxInFlight = 0;
  const pending: (() => void)[] = [];
  const work = (what: string, id: string) => {
    calls.push(`${what} ${id}`);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return new Promise<void>((res) => pending.push(() => {
      inFlight--;
      const r = recs.find((m) => m.id === id)!;
      Object.assign(r, { pid: 1, exit: null, conn: { ...r.conn!, id: port.pick(new Date(clock.t)).entry?.id ?? null } });
      res();
    }));
  };
  const registry: FailoverRegistry = {
    list: () => recs.map((r) => ({ ...r })),
    stop: async (id, reason) => {
      calls.push(`stop ${id} ${reason}`);
      Object.assign(recs.find((m) => m.id === id)!, { pid: null, exit: { code: 0, signal: null, at: "x", reason } });
      return recs.find((m) => m.id === id)!;
    },
    recordExit: (id, p) => Object.assign(recs.find((m) => m.id === id)!, { note: p.note }),
    sendNote: (id) => work("note", id),
    resendTurn: (id) => work("resend", id).then(() => true),
    lastTurnUuid: (id) => `turn-${id}`,
    childStderr: () => "",
    noteTurn: (id, r) => void turns.set(id, r.ok ? { ok: true } : { ok: false, error: r.error }),
    workerControl: () => ({ workers: { list: () => [] } }) as never,
  };
  const announced: ConnSwitchEvent[] = [];
  const notes: string[] = [];
  const f = new ConnectionFailover({
    registry, port, log: (l) => void notes.push(l), notify: (t) => void notes.push(t), announce: (e) => void announced.push(e), now: () => clock.t, random: () => 0.5,
    timers: { set: (fn, ms) => (timers.push({ fn, at: clock.t + ms, live: true }), timers.length - 1), clear: (h) => void (timers[h as number]!.live = false) },
  });
  const ev = (id: string, e: object) => f.onEvent({ type: "ev", managerId: id, ev: e });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  /** Moves the clock to `t` and runs every timer due by then. */
  const advance = async (ms: number) => {
    clock.t += ms;
    for (const t of timers) if (t.live && t.at <= clock.t) (t.live = false, t.fn());
    await flush();
  };
  const finishAll = async () => {
    while (pending.length) (pending.shift()!(), await flush());
  };
  return { f, recs, calls, turns, announced, notes, ev, advance, flush, finishAll, maxInFlight: () => maxInFlight, timers, clock };
}

const r401 = { type: "message", msgId: "x", text: "Invalid API key", toolUses: [], error: "authentication_failed" };
const r429 = { type: "retry", attempt: 1, max: 10, delayMs: 30_000, error: "rate_limit", status: 429 };

describe("failureOf: real errors only", () => {
  test("401/403/billing are rejected, 429 carries the reset, 5xx and overloaded are nothing", () => {
    expect(failureOf(r401 as never)).toEqual({ failure: { kind: "rejected" }, cause: "401" });
    expect(failureOf({ type: "retry", attempt: 1, max: 1, delayMs: 0, error: "x", status: 403 })?.cause).toBe("403");
    expect(failureOf({ type: "message", msgId: "", text: "", toolUses: [], error: "billing_error" })).toEqual({ failure: { kind: "billing" }, cause: "billing" });
    expect(failureOf(r429 as never, "2026-12-12T11:00:00.000Z")).toEqual({ failure: { kind: "rate_limit", resetsAt: "2026-12-12T11:00:00.000Z", retryDelayMs: 30_000 }, cause: "429" });
    for (const status of [500, 502, 529]) expect(failureOf({ type: "retry", attempt: 1, max: 10, delayMs: 1000, error: "overloaded_error", status })).toBeNull();
    expect(failureOf({ type: "message", msgId: "", text: "rate limit reached, token expired", toolUses: [] })).toBeNull(); // no text guessing
  });
});

describe("session failover", () => {
  test("10 sessions failing at once: one mark, resumes FIFO at most 2 at a time, each with a 0-3 s pause", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 10);
    for (const m of s.recs) s.ev(m.id, r429);
    await s.flush();
    expect(port.marks.length).toBe(1);
    expect(s.announced.map((e) => [e.kind, e.to?.id, e.managers.length])).toEqual([["switch", "b", 10]]);
    expect(s.calls.filter((c) => c.startsWith("stop")).length).toBe(10);
    expect(s.calls.some((c) => c.startsWith("resend") || c.startsWith("note"))).toBe(false); // jitter not elapsed
    await s.advance(1500);
    expect(s.calls.filter((c) => c.startsWith("resend")).map((c) => c.split(" ")[1])).toEqual(["m0", "m1"]);
    await s.finishAll();
    for (let i = 0; i < 10; i++) (await s.advance(1500), await s.finishAll());
    expect(s.calls.filter((c) => c.startsWith("resend")).map((c) => c.split(" ")[1])).toEqual(s.recs.map((m) => m.id));
    expect(s.maxInFlight()).toBe(FAILOVER_CONCURRENCY);
    expect(port.current).toBe("b");
  });

  test("replay seen: a note naming both connections, no resend", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1);
    s.ev("m0", { type: "user", uuid: "turn-m0", text: "hi" });
    s.ev("m0", r401);
    await s.flush();
    expect(s.turns.get("m0")?.error).toMatchObject({ class: "auth", retrying: true });
    await s.advance(3000);
    expect(s.calls).toEqual(["stop m0 connection", "note m0"]);
    expect(s.recs[0]!.note).toBe("[claude-manager] Connection A was rejected; switched to B. Check your last step, then continue.");
  });

  test("429 with a rate_limit reset: exhausted until that time", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1);
    s.ev("m0", { type: "rate_limit", window: "five_hour", resetsAt: "2026-12-12T13:00:00.000Z" });
    s.ev("m0", r429);
    expect(port.marks[0]!.failure).toEqual({ kind: "rate_limit", resetsAt: "2026-12-12T13:00:00.000Z", retryDelayMs: 30_000 });
    expect(port.health(port.entries[0]!, new Date(T0)).until).toBe("2026-12-12T13:00:00.000Z");
  });

  test("all exhausted: the chat waits for the earliest reset, one loud notice, then resumes", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 2);
    s.ev("m0", { type: "rate_limit", window: "five_hour", resetsAt: "2026-12-12T10:30:00.000Z" });
    s.ev("m0", r429);
    s.ev("m1", r429);
    await s.flush();
    expect(s.announced.map((e) => e.kind)).toEqual(["switch", "all-exhausted"]);
    expect(s.turns.get("m0")?.error?.message).toContain("resumes at 2026-12-12T10:30:00.000Z");
    expect(s.turns.get("m0")?.error?.retrying).toBeUndefined();
    await s.advance(29 * 60_000);
    expect(s.calls.filter((c) => !c.startsWith("stop"))).toEqual([]);
    await s.advance(60_000); // the reset passed
    await s.advance(3000); // the jitter
    expect(s.calls.filter((c) => !c.startsWith("stop"))).toEqual(["resend m0"]); // one chat first
    await s.finishAll();
    s.ev("m0", { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null });
    await s.advance(3000); // its good turn lets the rest go
    expect(s.calls.filter((c) => !c.startsWith("stop"))).toEqual(["resend m0", "resend m1"]);
  });

  test("5xx and overloaded never stop a chat; the failed turn records the class and is sent again once", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1);
    s.ev("m0", { type: "retry", attempt: 1, max: 10, delayMs: 1000, error: "overloaded_error", status: 529 });
    s.ev("m0", { type: "turn_end", subtype: "error", isError: true, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: "turn-m0" });
    expect(s.calls).toEqual([]);
    expect(port.marks).toEqual([]);
    expect(port.results).toEqual([{ id: "a", ok: false }]);
    expect(s.turns.get("m0")).toMatchObject({ ok: false, error: { class: "overloaded", next: "retried", retry: null } });
    await s.advance(15_000); // TURN_RETRY_DELAY_MS
    expect(s.calls).toEqual(["resend m0"]);
    expect(s.turns.get("m0")).toMatchObject({ ok: false, error: { retry: { outcome: "running" } } });
    s.ev("m0", { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null });
    expect(s.turns.get("m0")).toEqual({ ok: true });
  });

  test("switches per turn are capped at the entry count; past the cap the chat is parked, not left with a dead turn", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1);
    for (let i = 0; i < 4; i++) {
      port.health_.clear();
      s.ev("m0", r401);
      await s.flush();
      await s.advance(3000);
      await s.finishAll();
      Object.assign(s.recs[0]!, { conn: { ...s.recs[0]!.conn!, id: "a" } });
    }
    expect(s.calls.filter((c) => c.startsWith("stop")).length).toBe(3); // two switches, then the park
    expect(s.calls.filter((c) => c.startsWith("resend") || c.startsWith("note")).length).toBe(2); // the park resumes nothing by itself
    expect(s.turns.get("m0")?.error?.message).toBe("Claude connections failed 2 times this turn; replace a token in Settings › Claude › Connections");
  });

  test("a terminal session is marked but never switched; health offers a restart with the next entry", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1, { mode: "terminal" });
    s.ev("m0", r401);
    await s.advance(3000);
    expect(s.calls).toEqual([]);
    expect(port.marks.length).toBe(1);
    const w = connectionHealth(s.recs[0]!, connectionFacts(port, s.recs[0]!, new Date(T0)));
    expect(w.map((x) => [x.code, x.primaryAction.label, x.primaryAction.verb])).toEqual([["connection-failed-terminal", "Restart with B", "connection.restart"]]);
  });

  test("a settings.json env override: no switch, and health says failover cannot work", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1, { source: "settings:project" });
    s.ev("m0", r401);
    await s.advance(3000);
    expect(s.calls).toEqual([]);
    expect(port.marks).toEqual([]);
    const w = connectionHealth(s.recs[0]!, connectionFacts(port, s.recs[0]!, new Date(T0)));
    expect(w[0]).toMatchObject({ code: "connection-settings-override", severity: "error" });
  });

  test("a Bedrock/Vertex chat (source env): a provider 401 or 429 never marks a list entry or switches", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1, { source: "env" });
    s.ev("m0", r401);
    s.ev("m0", r429);
    await s.advance(3000);
    expect(s.calls).toEqual([]);
    expect(port.marks).toEqual([]);
    expect(s.announced).toEqual([]);
  });

  test("all out is announced again after a pick found a usable entry in between", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 4, { mode: "terminal" });
    for (const i of [1, 3]) s.recs[i]!.conn = { id: "b", name: "B", fp: port.fp(port.entries[1]!), source: "list", at: "x" };
    s.ev("m0", r401);
    s.ev("m1", r401);
    expect(s.announced.map((e) => e.kind)).toEqual(["dead", "dead", "all-exhausted"]);
    port.health_.clear(); // both recover
    s.ev("m2", r401); // a dies again; the pick finds b usable
    expect(s.announced.at(-1)).toMatchObject({ kind: "dead", to: { id: "b" } });
    s.ev("m3", r401);
    expect(s.announced.map((e) => e.kind)).toEqual(["dead", "dead", "all-exhausted", "dead", "dead", "all-exhausted"]);
  });

  test("a replaced token on a running session: a stale-stamp warning with Restart when idle", () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 1);
    port.replaceToken("a", "sk-unit-token-CC");
    const w = connectionHealth(s.recs[0]!, connectionFacts(port, s.recs[0]!, new Date(T0)));
    expect(w.map((x) => [x.code, x.primaryAction.label])).toEqual([["connection-stale", "Restart when idle"]]);
  });

  test("re-pick from the top after a failover lands on the first entry again: back-to-primary", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1);
    Object.assign(s.recs[0]!, { conn: { id: "b", name: "B", fp: port.fp(port.entries[1]!), source: "list", at: "x" } });
    port.current = "b"; // after an earlier failover A -> B; A is usable again
    s.ev("m0", r429);
    await s.flush();
    expect(s.announced.map((e) => [e.kind, e.from?.id, e.to?.id])).toEqual([["back-to-primary", "b", "a"]]);
    expect(port.current).toBe("a");
  });

  test("all exhausted, then the reset passes: the waiting chats resume and the move back is recorded", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 1);
    s.ev("m0", { type: "rate_limit", window: "five_hour", resetsAt: "2026-12-12T10:10:00.000Z" });
    s.ev("m0", r429);
    await s.flush();
    await s.advance(10 * 60_000);
    expect(s.announced.map((e) => e.kind)).toEqual(["switch", "all-exhausted", "back-to-primary"]);
    expect(s.announced[2]!.managers).toEqual(["m0"]);
  });

  test("all rejected (no reset time): the chat waits, health says why, and the owner's fix releases it", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 1);
    s.ev("m0", r401);
    await s.flush();
    expect(s.timers.filter((t) => t.live)).toEqual([]); // nothing to wait for by time
    expect(connectionHealth(s.recs[0]!, connectionFacts(port, s.recs[0]!, new Date(T0))).map((w) => w.code)).toEqual(["connection-none-usable"]);
    expect(s.f.release(true)).toBe(0); // still none usable
    port.replaceToken("a", "sk-unit-token-CC"); // the owner replaces the token
    expect(s.f.release(true)).toBe(1);
    await s.advance(3000);
    expect(s.calls).toEqual(["stop m0 connection", "resend m0"]);
  });

  test("a waiting chat the owner resumes by hand leaves the wait, and its turn result is recorded", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 1);
    s.ev("m0", r401);
    await s.flush();
    s.ev("m0", { type: "lifecycle", commandUuid: "x", state: "started" }); // its own child runs again
    s.ev("m0", { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null });
    expect(s.turns.get("m0")).toEqual({ ok: true });
    port.replaceToken("a", "sk-unit-token-CC");
    expect(s.f.release(true)).toBe(0);
  });

  test("host restart: chats the previous run stopped for a switch are resumed on a usable entry", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 2);
    Object.assign(s.recs[0]!, { pid: null, exit: { code: 0, signal: null, at: "x", reason: "connection" } });
    Object.assign(s.recs[1]!, { pid: null, exit: { code: 0, signal: null, at: "x", reason: "owner" } });
    s.f.boot();
    await s.advance(3000);
    expect(s.calls).toEqual(["resend m0"]);
  });

  test("a rate-limit reading is per connection and used once", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 2);
    Object.assign(s.recs[1]!, { conn: { id: "b", name: "B", fp: port.fp(port.entries[1]!), source: "list", at: "x" } });
    s.ev("m1", { type: "rate_limit", window: "five_hour", resetsAt: "2026-12-12T13:00:00.000Z" }); // on B
    s.ev("m0", r429); // A: no reading of its own
    expect(port.marks[0]).toEqual({ id: "a", failure: { kind: "rate_limit", retryDelayMs: 30_000 } });
    s.ev("m1", r429);
    expect(port.marks[1]).toEqual({ id: "b", failure: { kind: "rate_limit", resetsAt: "2026-12-12T13:00:00.000Z", retryDelayMs: 30_000 } });
  });
});

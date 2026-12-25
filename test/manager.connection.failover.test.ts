import { describe, expect, test } from "bun:test";
import { FAILOVER_CONCURRENCY } from "../src/host/connection.failover.ts";
import { BROKE_OFF } from "../src/host/connection.goon.ts";
import { RECHECK_BACKOFF_MS } from "../src/host/connection.recheck.ts";
import { failureOf } from "../src/host/connection.failure.ts";
import { connectionFacts } from "../src/host/connection.views.ts";
import { connectionHealth } from "../src/host/health.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";
import { r401, r429, scene, T0, TOKENS } from "./connection.scene.fixture.ts";

// The failover controller against a scripted registry and hand-driven timers (connection.scene.fixture.ts, no processes).

describe("failureOf: real errors only", () => {
  test("401/403/billing are rejected, 429 carries the reset, 5xx and overloaded are nothing", () => {
    expect(failureOf(r401 as never)).toEqual({ failure: { kind: "rejected" }, cause: "401" });
    expect(failureOf({ type: "retry", attempt: 1, max: 1, delayMs: 0, error: "x", status: 403 })?.cause).toBe("403");
    expect(failureOf({ type: "message", msgId: "", text: "", toolUses: [], error: "billing_error" })).toEqual({ failure: { kind: "billing" }, cause: "billing" });
    expect(failureOf(r429 as never, "2026-12-12T11:00:00.000Z")).toEqual({ failure: { kind: "rate_limit", resetsAt: "2026-12-12T11:00:00.000Z", retryDelayMs: 90_000 }, cause: "429" });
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

  const bash = { type: "message", msgId: "t", text: "", toolUses: [{ id: "tu1", name: "Bash", input: null }] };
  const end = (o: object) => ({ type: "turn_end", subtype: "success", isError: true, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: "turn-m0", ...o });

  test.each([
    ["the owner pressed Stop", end({ subtype: "interrupted", cut: { by: "owner" } })],
    ["the request was refused", end({ error: { text: 'API Error: 400 {"type":"error","error":{"type":"invalid_request_error"}}', errors: [] } })],
  ])("broken after a tool but %s: no note", async (_, ended) => {
    const s = scene(memPort([tokenEntry("a", TOKENS.a)]), 1);
    s.ev("m0", bash);
    s.ev("m0", ended);
    await s.advance(60_000);
    expect(s.calls).toEqual([]);
    expect(s.recs[0]!.note).toBeUndefined();
  });

  test("dropped after a tool with another connection: the move's resume carries the note, nothing is sent twice", async () => {
    const s = scene(memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]), 1);
    s.recs[0]!.note = undefined;
    const notes: (string | undefined)[] = [];
    s.ev("m0", bash);
    s.ev("m0", end({ error: { text: "fetch failed: ECONNRESET", errors: [] } }));
    notes.push(s.recs[0]!.note);
    await s.flush();
    await s.advance(3000);
    notes.push(s.recs[0]!.note);
    await s.finishAll();
    s.recs[0]!.note = undefined; // the send took it
    await s.advance(60_000);
    expect(notes[0]).toBe(BROKE_OFF);
    expect(notes[1]).toContain("Check your last step"); // the fixture's recordExit overwrites; the registry appends
    expect(s.calls).toEqual(["stop m0 connection", "note m0"]);
  });

  test("429 with a rate_limit reset: exhausted until that time", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1);
    s.ev("m0", { type: "rate_limit", window: "five_hour", resetsAt: "2026-12-12T13:00:00.000Z", rejected: true });
    s.ev("m0", r429);
    expect(port.marks[0]!.failure).toEqual({ kind: "rate_limit", resetsAt: "2026-12-12T13:00:00.000Z", retryDelayMs: 90_000 });
    expect(port.health(port.entries[0]!, new Date(T0)).until).toBe("2026-12-12T13:00:00.000Z");
    expect(s.turns.get("m0")?.error?.message).toBe("Kuota A habis, sementara pakai koneksi B.");
  });

  test("all exhausted: the chat waits for the earliest reset, one loud notice, then resumes", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 2);
    s.ev("m0", { type: "rate_limit", window: "five_hour", resetsAt: "2026-12-12T10:30:00.000Z", rejected: true });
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
    s.ev("m0", { type: "rate_limit", window: "five_hour", resetsAt: "2026-12-12T10:10:00.000Z", rejected: true });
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
    expect(s.timers.filter((t) => t.live).map((t) => t.at)).toEqual([T0 + RECHECK_BACKOFF_MS[0]]); // looks again at the next recheck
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

  test("a failing extra avoid (a bad caps state) is ignored: the entry is marked and the chat still moves", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1, { extraAvoid: () => { throw new Error("caps broken"); } });
    s.ev("m0", r401);
    await s.flush();
    expect(port.marks.map((m) => m.id)).toEqual(["a"]);
    expect(s.announced.map((e) => [e.kind, e.to?.id])).toEqual([["dead", "b"]]);
    expect(s.notes.some((n) => n.includes("extra avoid check failed"))).toBe(true);
    expect(s.calls).toEqual(["stop m0 connection"]);
  });

  test("a rate-limit reading is per connection and used once", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 2);
    Object.assign(s.recs[1]!, { conn: { id: "b", name: "B", fp: port.fp(port.entries[1]!), source: "list", at: "x" } });
    s.ev("m1", { type: "rate_limit", window: "five_hour", resetsAt: "2026-12-12T13:00:00.000Z", rejected: true }); // on B
    s.ev("m0", r429); // A: no reading of its own
    expect(port.marks[0]).toEqual({ id: "a", failure: { kind: "rate_limit", retryDelayMs: 90_000 } });
    s.ev("m1", r429);
    expect(port.marks[1]).toEqual({ id: "b", failure: { kind: "rate_limit", resetsAt: "2026-12-12T13:00:00.000Z", retryDelayMs: 90_000 } });
  });
});

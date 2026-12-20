import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiEvent } from "../src/host/chat.events.ts";
import { RETRY_RESULT_MAX_MS, TurnResults, TURN_EVENTS_MAX, TURN_RETRY_DELAY_MS } from "../src/host/connection.turns.ts";
import type { ManagerRecord, TurnError } from "../src/host/host.types.ts";
import { classifyTurn, NO_UUID_REASON, RETRY_PENDING_REASON } from "../src/host/turn.error.classify.ts";
import { managerTurns } from "../src/nodes/nodes.managers.ts";
import { SessionHeader } from "../src/web/components/manager.session.header.tsx";
import { isTabError } from "../src/web/lib/tab.status.ts";
import { noteFailure, resetFailures } from "../src/gateway/gateway.failures.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";

// TurnResults on its own: the one automatic retry (uuids, waits, side effects, one per manager) against a scripted
// registry and hand-driven timers, plus where the error shows (nodes, header, tab).

const T0 = Date.parse("2026-12-15T12:00:00Z"); // test-only
const OVERLOADED = { text: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', errors: [] };
const end = (o: { uuid?: string | null; isError?: boolean; error?: object }): Extract<UiEvent, { type: "turn_end" }> =>
  ({ type: "turn_end", subtype: "success", isError: o.isError ?? true, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: o.uuid ?? null, ...(o.isError === false ? {} : { error: o.error ?? OVERLOADED }) }) as never;
const tool = (name: string): UiEvent => ({ type: "message", msgId: "m", text: "", toolUses: [{ id: `t-${name}`, name, input: {} }] });

function scene() {
  const notes: ({ ok: true; error?: TurnError } | { ok: false; error: TurnError })[] = [];
  const resent: string[] = [];
  const timers: { fn: () => void; live: boolean }[] = [];
  const state = { last: "u1" };
  const rec = { id: "m", cwd: "/p", lastTurnOk: true } as ManagerRecord;
  const t = new TurnResults({
    registry: {
      noteTurn: (_id, r) => void notes.push(r), lastTurnUuid: () => state.last, list: () => [rec], childStderr: () => "",
      resendTurn: async (_id, uuid) => (resent.push(uuid!), true),
    },
    port: memPort([]), now: () => T0, log: () => undefined,
    timers: { set: (fn) => (timers.push({ fn, live: true }), timers.length - 1), clear: (h) => void (timers[h as number]!.live = false) },
  });
  const fire = async () => {
    for (const x of timers) if (x.live) (x.live = false, x.fn());
    await Bun.sleep(0);
  };
  const last = () => notes.at(-1)!;
  return { t, notes, resent, timers, state, fire, last };
}

describe("the gateway's facts for a routed entry", () => {
  const routedEntry = tokenEntry("a", "sk-list-token-AA", { api: "openai" });
  const NO_STATUS = { text: "", errors: [] };
  const gwScene = (gw?: string) => {
    const s = scene();
    const port = memPort([routedEntry]);
    const base = port.env;
    port.env = (b, e) => ({ ...base(b, e), ANTHROPIC_BASE_URL: "http://127.0.0.1:5000" });
    const rec = { id: "m", cwd: "/p", lastTurnOk: true, ...(gw ? { conn: { gw } } : {}) } as ManagerRecord;
    const t = new TurnResults({
      registry: { noteTurn: (_id, r) => void s.notes.push(r), lastTurnUuid: () => "u1", list: () => [rec], childStderr: () => "", resendTurn: async (_id, uuid) => (s.resent.push(uuid!), true) },
      port, now: () => T0, log: () => undefined, timers: { set: (fn) => (s.timers.push({ fn, live: true }), s.timers.length - 1), clear: () => undefined },
    });
    return { ...s, t };
  };
  const noStatus = () => end({ uuid: "u1", error: NO_STATUS });

  test("a recent stream failure of the entry becomes a stream cause and one resend", () => {
    resetFailures();
    noteFailure({ entryId: "a", at: T0 - 60_000, kind: "stream", status: null, type: "stream_cut" });
    const s = gwScene();
    s.t.end("m", noStatus(), routedEntry, false);
    expect(s.last()).toMatchObject({ ok: false, error: { class: "stream", next: "retried" } });
    expect(s.timers).toHaveLength(1);
  });

  test("a failure older than ten minutes, or none, stays unknown without a resend", () => {
    resetFailures();
    noteFailure({ entryId: "a", at: T0 - 11 * 60_000, kind: "stream", status: null, type: "stream_cut" });
    const s = gwScene();
    s.t.end("m", noStatus(), routedEntry, false);
    expect(s.last()).toMatchObject({ error: { class: "unknown", next: "owner" } });
    expect(s.timers).toHaveLength(0);
  });

  test("a failure from before this turn started is not blamed on it", () => {
    resetFailures();
    noteFailure({ entryId: "a", at: T0 - 60_000, kind: "stream", status: null, type: "stream_cut" });
    const s = gwScene();
    s.t.note("m", tool("Read")); // the turn starts now, after that failure
    s.t.end("m", noStatus(), routedEntry, false);
    expect(s.last()).toMatchObject({ error: { class: "unknown", next: "owner" } });
    expect(s.timers).toHaveLength(0);
  });

  test("a stamped gateway URL that is not the current one is gone: a network cause, resent once", () => {
    resetFailures();
    const s = gwScene("http://127.0.0.1:4000");
    s.t.end("m", noStatus(), routedEntry, false);
    expect(s.last()).toMatchObject({ error: { class: "network", next: "retried" } });
  });

  test("an entry that is not routed never gets gateway facts", () => {
    resetFailures();
    const plain = tokenEntry("p", "sk-list-token-PP");
    noteFailure({ entryId: "p", at: T0 - 1000, kind: "stream", status: null, type: "stream_cut" });
    const s = gwScene();
    s.t.end("m", noStatus(), plain, false);
    expect(s.last()).toMatchObject({ error: { class: "unknown" } });
  });
});

describe("the one automatic retry", () => {
  test("a retryable failure on a turn with no uuid (a task notification) is never resent", () => {
    const s = scene();
    s.t.end("m", end({ uuid: null }), undefined, false);
    expect(s.timers).toHaveLength(0);
    expect(s.last()).toMatchObject({ ok: false, error: { class: "overloaded", next: "owner" } });
    expect(s.last().error!.message).toContain(NO_UUID_REASON);
  });

  test("an owner message during the wait drops the retry; the error says so and is ignorable", async () => {
    const s = scene();
    s.t.end("m", end({ uuid: "u1" }), undefined, false);
    expect(s.last().error).toMatchObject({ next: "retried" });
    s.state.last = "u2"; // the owner sent a new message within TURN_RETRY_DELAY_MS
    await s.fire();
    expect(s.resent).toEqual([]);
    expect(s.last().error).toMatchObject({ next: "ignore" });
    expect(s.last().error!.message).toContain("a newer message was sent");
    expect(TURN_RETRY_DELAY_MS).toBe(15_000);
  });

  test("only the resend's own result counts, by exact uuid; a failed retry is never resent", async () => {
    const s = scene();
    s.t.end("m", end({ uuid: "u1" }), undefined, false);
    await s.fire();
    expect(s.resent).toHaveLength(1);
    expect(s.last().error!.retry).toMatchObject({ outcome: "running" });
    s.t.end("m", end({ uuid: s.resent[0]! }), undefined, false);
    expect(s.last().error).toMatchObject({ next: "owner", retry: { outcome: "failed" } });
    await s.fire();
    expect(s.resent).toHaveLength(1);
  });

  test("another turn end first (an older Claude Code without the uuid) closes the retry as unknown; later failures retry again", async () => {
    const s = scene();
    s.t.end("m", end({ uuid: "u1" }), undefined, false);
    await s.fire();
    s.t.end("m", end({ uuid: null, isError: false }), undefined, false);
    expect(s.notes.at(-2)).toMatchObject({ ok: false, error: { next: "owner", retry: { outcome: "unknown" } } });
    expect(s.notes.at(-2)!.error!.message).toContain("another turn ended first");
    expect(s.last()).toEqual({ ok: true });
    s.t.end("m", end({ uuid: "u1" }), undefined, false);
    expect(s.last().error).toMatchObject({ next: "retried" });
    await s.fire();
    expect(s.resent).toHaveLength(2);
  });

  test("no result within RETRY_RESULT_MAX_MS closes the retry as unknown", async () => {
    const s = scene();
    s.t.end("m", end({ uuid: "u1" }), undefined, false);
    await s.fire(); // the resend
    expect(s.last().error!.retry).toMatchObject({ outcome: "running" });
    await s.fire(); // RETRY_RESULT_MAX_MS later
    expect(s.last().error).toMatchObject({ next: "owner", retry: { outcome: "unknown" } });
    expect(s.last().error!.message).toContain(`no result came within ${RETRY_RESULT_MAX_MS / 60_000} min`);
    s.t.end("m", end({ uuid: "u1" }), undefined, false);
    expect(s.last().error).toMatchObject({ next: "retried" });
  });

  test("the retry's good result keeps the error with 'ok'", async () => {
    const s = scene();
    s.t.end("m", end({ uuid: "u1" }), undefined, false);
    await s.fire();
    s.t.end("m", end({ uuid: s.resent[0]!, isError: false }), undefined, false);
    expect(s.last()).toMatchObject({ ok: true, error: { class: "overloaded", retry: { outcome: "ok" } } });
  });

  test("a side-effect tool early in a long turn still blocks the retry", () => {
    const s = scene();
    s.t.note("m", tool("Bash"));
    for (let i = 0; i <= TURN_EVENTS_MAX; i++) s.t.note("m", tool("Read"));
    s.t.end("m", end({ uuid: "u1" }), undefined, false);
    expect(s.timers).toHaveLength(0);
    expect(s.last().error!.message).toContain("Bash already ran");
  });

  test("one pending retry per manager: a second failure while one waits is left to the owner", () => {
    const s = scene();
    s.t.end("m", end({ uuid: "u1" }), undefined, false);
    s.state.last = "u2";
    s.t.end("m", end({ uuid: "u2" }), undefined, false);
    expect(s.timers).toHaveLength(1);
    expect(s.last().error!.message).toContain(RETRY_PENDING_REASON);
  });
});

describe("classifier order", () => {
  const input = (text: string, events: UiEvent[] = []) => ({ result: { subtype: "success", text, errors: [], terminalReason: null }, events, exit: null, stderr: "", garbled: 0, retried: false });
  test("an HTTP 4xx wins over timeout or network words in its text", () => {
    expect(classifyTurn(input('API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"network timeout field invalid"}}')).class).toBe("api");
  });
  test("an earlier 529 retry in the turn does not make a later failure 'overloaded'", () => {
    const early: UiEvent = { type: "retry", attempt: 1, max: 10, delayMs: 0, error: "overloaded_error", status: 529 };
    expect(classifyTurn(input("", [early, { type: "tool_result", toolUseId: "t", isError: true, preview: "x" }])).class).not.toBe("overloaded");
    expect(classifyTurn(input("the hook guard.sh failed", [early])).class).toBe("hook");
    expect(classifyTurn(input("", [early])).class).toBe("overloaded"); // nothing else said: the last event explains it
  });
});

describe("where the error shows", () => {
  const err: TurnError = { class: "overloaded", message: "m", at: "2026-12-15T12:00:00Z", next: "retried", retry: { at: "2026-12-15T12:01:00Z", outcome: "ok" }, raw: "/Users/someone/secret/path stderr" };
  const rec = (o: Partial<ManagerRecord>) => ({ id: "11111111-1111-4111-8111-111111111111", cwd: "/p", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null, createdAt: "2026-12-15T11:00:00Z", lastEventAt: null, pid: 1, exit: null, restarts: [], ...o }) as ManagerRecord;

  test("nodes status --json carries class, message, at and retry, never raw", () => {
    const [turn] = managerTurns([rec({ lastTurnOk: false, lastError: err })]);
    expect(turn!.lastError).toEqual({ class: "overloaded", message: "m", at: err.at, retry: err.retry });
  });

  test("the session header and the tab: ignorable or retried-ok errors are not red or stuck", () => {
    const header = (e: TurnError) => renderToStaticMarkup(createElement(SessionHeader, { manager: rec({ lastTurnOk: false, lastError: e }), costUsd: 0, running: false, readOnly: false, busy: null, onInterrupt: () => {}, onStop: () => {}, onResume: () => {}, onPin: () => {}, onRename: () => {}, onForget: () => {}, onMode: () => {} } as never));
    expect(header(err)).not.toContain('role="alert"');
    expect(header({ ...err, class: "interrupted", next: "ignore", retry: null })).not.toContain('role="alert"');
    expect(header({ ...err, next: "owner", retry: null })).toContain('role="alert"');
    const row = (e: TurnError) => ({ ...rec({ lastTurnOk: false, lastError: e }), workers: 0 }) as never;
    expect(isTabError(row({ ...err, next: "ignore", retry: null }), T0)).toBe(false);
    expect(isTabError(row({ ...err, retry: { at: err.at, outcome: "running" } }), T0)).toBe(false);
    expect(isTabError(row({ ...err, next: "owner", retry: null }), T0)).toBe(true);
  });
});

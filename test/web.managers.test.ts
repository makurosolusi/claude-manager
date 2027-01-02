import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mapLine, newMapState } from "../src/host/chat.events.ts";
import type { Approval } from "../src/host/approvals.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { toMessage } from "../src/managers/transcript.read.ts";
import { olderThanLive } from "../src/web/components/manager.session.model.tsx";
import type { PolicyRequest } from "../src/policy/policy.types.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import * as client from "../src/web/lib/managers.client.ts";
import { applyEvent, applyEvents, applySnapshot, emptyChat, HISTORY_MAX, managerBadge, needsYou, type WireEvent } from "../src/web/lib/managers.model.ts";
import { BACKOFF_BASE_MS, BACKOFF_MAX_MS,ManagersSocket, type SocketLike } from "../src/web/lib/managers.socket.ts";
import { PAGE_ID } from "../src/web/lib/voice.client.ts";

const turnEnd = (extra: object = {}): WireEvent => ({ type: "turn_end", subtype: "success", isError: false, costUsd: 0.12, durationMs: 5, terminalReason: null, userMessageUuid: "u1", ...extra });
const msg = (msgId: string, text = "hi", toolUses: { id: string; name: string; input: unknown }[] = []): WireEvent => ({ type: "message", msgId, text, toolUses });

describe("chat reducer", () => {
  test("deltas merge per message and move into the final message", () => {
    let s = applyEvent(emptyChat(), { type: "delta", msgId: "m1", kind: "text", text: "Hel" });
    s = applyEvent(s, { type: "delta", msgId: "m1", kind: "text", text: "lo" });
    s = applyEvent(s, { type: "delta", msgId: "m1", kind: "thinking", text: "hmm" });
    expect(s.streaming.m1).toEqual({ text: "Hello", thinking: "hmm" });
    expect(s.turn).toBe("running");
    s = applyEvent(s, msg("m1", "Hello"));
    expect(s.streaming.m1).toBeUndefined();
    expect(s.messages.map((m) => m.text)).toEqual(["Hello"]);
  });

  test("a tool call opens running and closes done or error", () => {
    let s = applyEvent(emptyChat(), msg("m1", "", [{ id: "t1", name: "Bash", input: { command: "ls" } }, { id: "t2", name: "Read", input: {} }]));
    expect(s.tools.t1?.status).toBe("running");
    s = applyEvent(s, { type: "tool_result", toolUseId: "t1", isError: false, preview: "ok" });
    s = applyEvent(s, { type: "tool_result", toolUseId: "t2", isError: true, preview: "no" });
    expect(s.tools.t1).toMatchObject({ status: "done", preview: "ok", name: "Bash" });
    expect(s.tools.t2?.status).toBe("error");
  });

  test("turn end idles the turn and records cost", () => {
    let s = applyEvent(emptyChat(), { type: "user", uuid: "u1", text: "go" });
    expect(s.turn).toBe("running");
    s = applyEvent(s, turnEnd());
    expect(s).toMatchObject({ turn: "idle", costUsd: 0.12 });
  });

  test("events repeated after a catch-up snapshot are dropped", () => {
    const base = [{ type: "user", uuid: "u1", text: "go" }, msg("m1", "done", [{ id: "t1", name: "Bash", input: {} }]), { type: "tool_result", toolUseId: "t1", isError: false, preview: "x" }, turnEnd()];
    const snap = applySnapshot(base);
    const again = applyEvents(snap, [...base, { type: "delta", msgId: "m1", kind: "text", text: "done" }]);
    expect(again).toBe(snap);
    expect(again.messages).toHaveLength(2);
    expect(again.costUsd).toBe(0.12);
  });

  test("event ids and delta offsets dedupe too", () => {
    let s = applyEvent(emptyChat(), { type: "notice", text: "a", id: "e1" } as WireEvent);
    s = applyEvent(s, { type: "notice", text: "a", id: "e1" } as WireEvent);
    expect(s.messages).toHaveLength(1);
    s = applyEvent(s, { type: "delta", msgId: "m", kind: "text", text: "abc", offset: 0 } as WireEvent);
    s = applyEvent(s, { type: "delta", msgId: "m", kind: "text", text: "bcde", offset: 1 } as WireEvent);
    s = applyEvent(s, { type: "delta", msgId: "m", kind: "text", text: "cd", offset: 2 } as WireEvent);
    expect(s.streaming.m?.text).toBe("abcde");
  });

  test("history is capped", () => {
    let s = emptyChat();
    for (let i = 0; i < HISTORY_MAX + 5; i++) s = applyEvent(s, msg(`m${i}`, "x", [{ id: `t${i}`, name: "T", input: null }]));
    expect(s.messages).toHaveLength(HISTORY_MAX);
    expect(s.messages[0]?.id).toBe("m5");
    expect(s.tools.t0).toBeUndefined();
    expect(s.tools.t5).toBeDefined();
  });
});

/** A real fixture mapped to host events; each `wait_user` cue numbers the next turn's {{USER_UUID}} u-1, u-2, ... */
async function hostEvents(name: string): Promise<WireEvent[]> {
  let turn = 0;
  const st = newMapState();
  return (await Bun.file(join(import.meta.dir, "fixtures", "stream-json", `${name}.jsonl`)).text()).trim().split("\n").flatMap((l) => {
    if (l.includes(`"__cue":"wait_user"`)) turn++;
    const ev = l.includes(`"__cue"`) ? null : mapLine(JSON.parse(l.replaceAll("{{USER_UUID}}", `u-${turn}`)), st);
    return ev ? [ev] : [];
  });
}

describe("chat reducer on real captures (PLAN/13)", () => {
  test("a result with no user message uuid idles the chat only when no owner turn is queued or running", async () => {
    let s = emptyChat();
    const after: string[] = [];
    for (const ev of await hostEvents("worker-tasks")) {
      s = applyEvent(s, ev);
      if (ev.type === "turn_end") after.push(`${ev.userMessageUuid ?? "notification"}:${s.turn}`);
    }
    // u-2 and u-4 were queued while a task notification's turn ran; the last notification turn ran with nothing queued.
    expect(after).toEqual(["u-1:idle", "notification:running", "u-2:idle", "u-3:idle", "notification:running", "u-4:idle", "notification:idle"]);
    expect(s.pending).toEqual([]);
  });

  test("pending owner turns follow lifecycle and are dropped on a restart", () => {
    let s = applyEvent(emptyChat(), { type: "lifecycle", commandUuid: "u1", state: "queued" });
    s = applyEvent(s, { type: "lifecycle", commandUuid: "u1", state: "started" });
    s = applyEvent(s, msg("m1"));
    s = applyEvent(s, turnEnd({ userMessageUuid: null }));
    expect(s).toMatchObject({ turn: "running", pending: ["u1"] });
    s = applyEvent(s, { type: "system", kind: "restarted", text: "Restarted" });
    expect(s.pending).toEqual([]);
    expect(applyEvent(s, turnEnd({ userMessageUuid: null })).turn).toBe("idle");
    const cancelled = applyEvent(applyEvent(emptyChat(), { type: "lifecycle", commandUuid: "u2", state: "queued" }), { type: "lifecycle", commandUuid: "u2", state: "cancelled" });
    expect(cancelled.pending).toEqual([]);
  });

  test("/compact shows one Context compacted row and the context from post_tokens", async () => {
    const s = applySnapshot(await hostEvents("compact"));
    expect(s.messages.filter((m) => m.system === "compact").map((m) => m.text)).toEqual(["Context compacted"]);
    expect(s.messages.map((m) => m.text)).toEqual(["Reply with only: ok", "ok", "Context compacted", "/compact"]);
    expect(s).toMatchObject({ turn: "idle", contextPct: 0.1 });
  });

  test("the compact row keeps its summary, and a CLI message after it is its own message (the addendum was swallowed)", () => {
    const cli = "[claude-manager] Message sent with the command line by cli:\nAddendum: also check the logs";
    let s = applyEvent(emptyChat(), { type: "system", kind: "compact", text: "Context compacted", at: 1 } as WireEvent);
    s = applyEvent(s, { type: "system", kind: "compact", text: "Context compacted", summary: "the summary", at: 2 } as WireEvent);
    s = applyEvent(s, { type: "user", uuid: "u-cli", text: cli, at: 3 } as WireEvent);
    expect(s.messages.map((m) => [m.system ?? m.role, m.text, m.summary])).toEqual([["compact", "Context compacted", "the summary"], ["user", cli, undefined]]);
  });

  test("a compaction is one row: running, then done with what came along; a failed or cut one leaves nothing", () => {
    const sys = (kind: string, o: object = {}) => ({ type: "system", kind, text: kind === "compact-failed" ? "" : "Context compacted", at: 5, ...o }) as WireEvent;
    const rows = (s: ReturnType<typeof emptyChat>) => s.messages.map((m) => [m.system, m.text, m.summary]);
    const running = applyEvent(applyEvent(emptyChat(), sys("compacting")), sys("compacting"));
    expect(rows(running).map((r) => r[0])).toEqual(["compacting"]);
    const done = [sys("compact"), sys("compact", { carried: 12 }), sys("compact", { summary: "the summary" })].reduce(applyEvent, running);
    expect(rows(done)).toEqual([["compact", "Context compacted · 12", "the summary"]]);
    expect(rows(applyEvent(running, sys("compact-failed")))).toEqual([]);
    expect(rows(applyEvent(running, { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null } as WireEvent))).toEqual([]);
    // The child that was tidying is gone: its row must not stay for ever.
    for (const kind of ["restored", "restarted", "host-restart"]) expect(rows(applyEvent(running, sys(kind, { text: kind }))).map((r) => r[0])).toEqual([kind]);
  });

  // One tidy as the host's ring holds it (each event stamped once; the host's own carries the boundary's time). The page merges the
  // same ring again on every load (REST, then the socket snapshot) and on every reconnect.
  const tidied = (tidy: string | undefined, at: number, carried?: number) => {
    const ev = (kind: string, ms: number, o: object = {}) => ({ type: "system", kind, text: kind === "compact" ? "Context compacted" : "Compacting", at: at + ms, ...(tidy && kind === "compact" ? { tidy } : {}), ...o }) as WireEvent;
    return [ev("compacting", 0), ev("compact", 1), ...(carried ? [ev("compact", 1, { carried })] : []), ev("compact", 2, { summary: "the summary" })];
  };
  const merged = (...lists: WireEvent[][]) => lists.flat().reduce(applyEvent, emptyChat()).messages.map((m) => m.text);
  const reply = { type: "message", msgId: "after", text: "going on", toolUses: [], at: 50 } as WireEvent;

  test("one tidy stays one row when the same events are merged again, also from a host that sends no id", () => {
    for (const tidy of ["b1", undefined]) {
      for (const carried of [undefined, 16]) {
        const run = tidied(tidy, 10, carried);
        const row = carried ? "Context compacted · 16" : "Context compacted";
        expect(merged(run, run)).toEqual([row]);
        expect(merged([...run, reply], [...run, reply])).toEqual([row, "going on"]);
      }
    }
  });

  test("two tidies stay two rows, also when nothing stands between them", () => {
    const rows = ["Context compacted · 3", "Context compacted · 4"];
    for (const ids of [["b1", "b2"], [undefined, undefined]]) {
      const [a, b] = [tidied(ids[0], 10, 3), tidied(ids[1], 20, 4)];
      expect(merged(a, b, a, b)).toEqual(rows);
    }
    expect(merged(tidied("b1", 10, 3).slice(1), tidied("b2", 20, 4).slice(1))).toEqual(rows);
  });

  test("a boundary handled again later is the same tidy by its id, wherever its row stands", () => {
    expect(merged([...tidied("b1", 10, 16), reply], tidied("b1", 900, 17))).toEqual(["Context compacted · 17", "going on"]);
  });

  test("a reloaded tidy is one row: the history's notice gives way to the live row of the same boundary", () => {
    const entry = (uuid: string, tidy: string) => toMessage({ type: "user", uuid, parentUuid: tidy, isCompactSummary: true, message: { content: "made up summary" } }, 0, true)!;
    const history = [entry("s0", "b0"), entry("s1", "b1")];
    const live = tidied("b1", 10).reduce(applyEvent, emptyChat());
    expect(olderThanLive(history, live).map((m) => m.tidy)).toEqual(["b0"]);
    expect(live.messages.map((m) => m.tidy)).toEqual(["b1"]);
    expect(olderThanLive(history, emptyChat()).map((m) => m.tidy)).toEqual(["b0", "b1"]);
  });

  test("notes and denials are not doubled by a second merge; two at different times are two", () => {
    const notes = (at: number) => [{ type: "notice", text: "[Request interrupted by user]", at }, { type: "denied", tool: "Bash", at: at + 1 }] as WireEvent[];
    const rows = ["[Request interrupted by user]", "Blocked by policy: Bash"];
    expect(merged(notes(5), notes(5))).toEqual(rows);
    expect(merged(notes(5), notes(7), notes(5), notes(7))).toEqual([...rows, ...rows]);
  });

  test("events carry their time onto messages and tool calls", () => {
    let s = applyEvent(emptyChat(), { type: "message", msgId: "m1", text: "", toolUses: [{ id: "t1", name: "Bash", input: {} }], at: 1000 } as WireEvent);
    s = applyEvent(s, { type: "tool_result", toolUseId: "t1", isError: false, preview: "ok", at: 4000 } as WireEvent);
    expect(s.messages[0]!.at).toBe(1000);
    expect(s.tools.t1).toMatchObject({ status: "done", startedAt: 1000, endedAt: 4000 });
    expect(applyEvent(emptyChat(), { type: "notice", text: "x", at: 7 } as WireEvent).messages[0]!.at).toBe(7);
    expect(applyEvent(emptyChat(), msg("m2", "hi", [{ id: "t2", name: "Read", input: {} }])).tools.t2).not.toHaveProperty("startedAt"); // an older host sends no time
  });
});

const rec = (over: Partial<ManagerRecord>): ManagerRecord => ({
  id: "m", cwd: "/p", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-01-01T00:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});
const exit = (reason: NonNullable<ManagerRecord["exit"]>["reason"], detail?: string) => ({ code: 1, signal: null, at: "t", reason, detail });

describe("managerBadge", () => {
  test("covers each state", () => {
    expect(managerBadge(rec({ status: "working" }))).toEqual({ label: "working", tone: "info" });
    expect(managerBadge(rec({ status: "needs_you" }))).toEqual({ label: "needs_you", tone: "warn" });
    expect(managerBadge(rec({ status: "waiting" }))).toEqual({ label: "idle", tone: "ok" });
    expect(managerBadge(rec({ status: "suspended" })).label).toBe("suspended");
    expect(managerBadge(rec({ status: "exited", exit: exit("owner") }))).toEqual({ label: "exited", tone: "muted" });
    expect(managerBadge(rec({ status: "exited", exit: exit("crash", "SIGKILL") }))).toEqual({ label: "crashed", tone: "bad", reason: "SIGKILL" });
    expect(managerBadge(rec({ status: "exited", exit: exit("crash-loop") }))).toEqual({ label: "crash-loop", tone: "bad", reason: "crash-loop" });
  });
});

describe("needsYou", () => {
  test("sorts oldest first with one action each, no duplicate manager card", () => {
    const approval = { id: "a1", managerId: "m1", tool: "Bash", status: "pending", createdAt: "2026-01-01T00:03:00Z" } as Approval;
    const done = { ...approval, id: "a0", status: "allowed" } as Approval;
    const policy = { id: "p1", createdAt: "2026-01-01T00:01:00Z", reasons: ["need git push"], status: "pending" } as PolicyRequest;
    const managers = [rec({ id: "m1", status: "needs_you" }), rec({ id: "m2", status: "needs_you", lastEventAt: "2026-01-01T00:02:00Z" }), rec({ id: "m3" })];
    const items = needsYou([approval, done], [policy], managers);
    expect(items.map((i) => `${i.kind}:${i.id}`)).toEqual(["policy:p1", "manager:m2", "approval:a1"]);
    expect(items.map((i) => i.action.verb)).toEqual(["review", "open", "review"]);
  });
});

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: any[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  send(d: string) { this.sent.push(JSON.parse(d)); }
  close() { this.readyState = 3; }
  open() { this.onopen?.({}); }
  recv(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  drop(code: number) { this.readyState = 3; this.onclose?.({ code }); }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("ManagersSocket", () => {
  let timers: { fn: () => void; ms: number }[];
  let tokens: boolean[];
  const make = (clearTimer: (h: unknown) => void = () => {}) => new ManagersSocket({
    url: "ws://x/api/managers/ws",
    createSocket: (u) => new FakeSocket(u),
    getToken: async (fresh) => { tokens.push(fresh); return fresh ? "new" : "old"; },
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    clearTimer,
    random: () => 0,
  });
  const last = () => FakeSocket.all.at(-1)!;
  const up = async (s: ManagersSocket) => { await flush(); last().open(); last().recv({ type: "ready" }); return s; };

  beforeEach(() => { FakeSocket.all = []; timers = []; tokens = []; });

  test("sends hello, subscribes on ready, backs off and re-subscribes", async () => {
    const s = await up(make());
    expect(last().sent[0]).toEqual({ type: "hello", token: "old", page: PAGE_ID });
    s.subscribe("a");
    s.subscribe("b");
    s.unsubscribe("b");
    expect(last().sent.slice(1)).toEqual([{ type: "sub", id: "a" }, { type: "sub", id: "b" }, { type: "unsub", id: "b" }]);
    s.subscribe("c");
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      last().drop(1006);
      delays.push(timers.at(-1)!.ms);
      timers.at(-1)!.fn();
      await flush();
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, BACKOFF_MAX_MS, BACKOFF_MAX_MS]);
    last().open();
    last().recv({ type: "ready" });
    expect(last().sent.filter((f) => f.type === "sub").map((f) => f.id)).toEqual(["a", "c"]);
    s.close();
  });

  test("forwards frames to listeners", async () => {
    const s = await up(make());
    const got: unknown[] = [];
    s.on("inbox", (f) => got.push(f));
    last().recv({ type: "inbox", count: 2 });
    expect(got).toEqual([{ type: "inbox", count: 2 }]);
  });

  test("4403 does not reconnect and emits revoked once", async () => {
    const s = await up(make());
    let revoked = 0;
    s.on("revoked", () => revoked++);
    last().recv({ type: "revoked" });
    last().drop(4403);
    expect(revoked).toBe(1);
    expect(timers).toHaveLength(0);
    await flush();
    expect(FakeSocket.all).toHaveLength(1);
  });

  test("4401 refetches the token once and retries at once", async () => {
    make();
    await flush();
    last().open();
    last().drop(4401);
    await flush();
    expect(tokens).toEqual([false, true]);
    expect(FakeSocket.all).toHaveLength(2);
    last().open();
    expect(last().sent[0]).toEqual({ type: "hello", token: "new", page: PAGE_ID });
    last().drop(4401); // second failure backs off instead of looping
    expect(timers).toHaveLength(1);
    expect(tokens).toEqual([false, true]);
  });

  test("4408 backs off from the base delay instead of reconnecting at once", async () => {
    await up(make());
    last().drop(4408);
    await flush();
    expect(FakeSocket.all).toHaveLength(1);
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe(BACKOFF_BASE_MS);
    timers[0]!.fn();
    await flush();
    expect(FakeSocket.all).toHaveLength(2);
  });

  test("the line is back while it waits: connects at once, the wait is cleared and the backoff starts over", async () => {
    const cleared: unknown[] = [];
    const s = await up(make((h) => cleared.push(h)));
    for (let i = 0; i < 4; i++) { last().drop(1006); timers.at(-1)!.fn(); await flush(); }
    last().drop(1006);
    expect(timers.at(-1)!.ms).toBe(BACKOFF_MAX_MS);
    const before = FakeSocket.all.length;
    s.retryNow();
    s.retryNow(); // done twice: still one try
    await flush();
    expect(FakeSocket.all).toHaveLength(before + 1);
    expect(cleared).toEqual([timers.length]);
    last().drop(1006);
    expect(timers.at(-1)!.ms).toBe(BACKOFF_BASE_MS);
  });

  test("the line is back during a try: the try goes on, and its failure is retried after the base delay", async () => {
    const s = await up(make());
    for (let i = 0; i < 4; i++) { last().drop(1006); timers.at(-1)!.fn(); await flush(); }
    const before = FakeSocket.all.length;
    s.retryNow();
    await flush();
    expect(FakeSocket.all).toHaveLength(before);
    last().drop(1006);
    expect(timers.at(-1)!.ms).toBe(BACKOFF_BASE_MS);
  });

  test("a connected or closed socket is left alone when the line is back", async () => {
    const s = await up(make());
    s.retryNow();
    await flush();
    expect(FakeSocket.all).toHaveLength(1);
    last().drop(1006);
    s.close();
    s.retryNow();
    await flush();
    expect(FakeSocket.all).toHaveLength(1);
  });
});

describe("managers client", () => {
  const realFetch = globalThis.fetch;
  let calls: { url: string; init: RequestInit }[];
  let reply: (url: string) => Response;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  beforeEach(() => {
    calls = [];
    resetSession();
    reply = () => json({});
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return url === "/api/session" ? json({ write: true, token: "tok" }) : reply(url);
    }) as unknown as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

  test("writes send the token header and a JSON body", async () => {
    reply = () => json({ accepted: true });
    const res = await client.sendMessage("sid", "hello");
    const w = calls.find((c) => c.url === "/api/managers/sid/messages")!;
    expect(w.init.method).toBe("POST");
    expect((w.init.headers as Record<string, string>)["X-CM-Token"]).toBe("tok");
    const body = JSON.parse(String(w.init.body));
    expect(body.text).toBe("hello");
    expect(body.uuid).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.uuid).toBe(body.uuid);
  });

  test("transcript GET carries the cursor and no token", async () => {
    reply = () => json({ items: [], before: null, skipped: 0 });
    await client.fetchTranscript("sid", 120, 10);
    expect(calls[0]?.url).toBe("/api/managers/sid/transcript?before=120&limit=10");
    expect(calls).toHaveLength(1);
  });

  test("forget and revoke use DELETE", async () => {
    await client.forget("sid");
    await client.revokeDevice("abc");
    expect(calls.filter((c) => c.init.method === "DELETE").map((c) => c.url)).toEqual(["/api/managers/sid", "/api/devices/abc"]);
  });

  test("503 start-host becomes a typed flag", async () => {
    reply = () => json({ error: "host is not running", action: "start-host" }, 503);
    const err = await client.listManagers().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(client.ManagersApiError);
    expect(err).toMatchObject({ status: 503, startHost: true, serverMessage: "The app's background service is stopped, so this cannot load." });
  });

  test("other errors carry status and message", async () => {
    reply = () => json({ error: "manager cap reached" }, 409);
    const err = await client.startManager({}).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 409, startHost: false, serverMessage: "manager cap reached" });
    expect((err as Error).message).toContain("manager cap reached");
  });

  test("a 403 token error refetches the session and retries once", async () => {
    let n = 0;
    reply = () => (n++ === 0 ? json({ error: "invalid token" }, 403) : json({ forgotten: true }));
    expect(await client.forget("sid")).toEqual({ forgotten: true });
    expect(calls.filter((c) => c.url === "/api/session")).toHaveLength(2);
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as store from "../src/brain/brain.store.ts";
import { BRAIN_STALE_CODE } from "../src/brain/brain.store.ts";
import { BRAIN_SECTIONS, type BrainView } from "../src/brain/brain.types.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { contextPctOf, type UiEvent } from "../src/host/chat.events.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { CONTEXT_CHECKPOINT_PCT, HostBrain, type HostBrainDeps } from "../src/host/host.brain.ts";
import { TAKEOVER_TEXT } from "../src/host/host.brain.inject.ts";
import { hostCall, hostSubscribe } from "../src/host/host.client.ts";
import { startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import { buildHandlers } from "../src/host/host.dispatch.ts";
import type { HostHandlers } from "../src/host/host.socket.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { contextWindow } from "../src/server/context.window.ts";
import { useTempHome } from "./test.home.ts";

const KEY = "-proj";
const T0 = Date.parse("2026-11-25T10:00:00.000Z");
const CTX = {} as never; // test-only: the brain verbs ignore the connection context
const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");

const disposers: (() => unknown)[] = [];
// Before useTempHome: afterEach hooks run in registration order, so disposers run while this test's HOME exists.
afterEach(async () => {
  for (const d of disposers.splice(0).reverse()) await d();
});
const home = useTempHome();

const project = () => {
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
};
/** A transcript with one user and one assistant turn. */
function transcript(name = "t.jsonl", text = "Edited a.ts"): string {
  const path = join(home.home, name);
  writeFileSync(path, [
    { type: "user", uuid: "u1", message: { content: "fix a.ts" } },
    { type: "assistant", uuid: "a1", message: { model: "haiku", content: [{ type: "text", text }, { type: "tool_use", name: "Edit" }] } },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  return path;
}
/** A transcript for `session` where the hooks put it: under `claudeDir()/projects/`. */
function projectTranscript(session: string): string {
  const path = join(home.claude, "projects", "-p", `${session}.jsonl`);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, readFileSync(transcript(), "utf8"));
  return path;
}
const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: "11111111-2222-4333-8444-555555555555", cwd: project(), projectKey: KEY, brainKey: KEY, agent: "manager", mode: "chat", pinned: true,
  status: "waiting", transcriptPath: transcript(), createdAt: "2026-11-25T09:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});

function setup(over: Partial<HostBrainDeps> = {}) {
  const recs: ManagerRecord[] = [];
  const events: HostEvent[] = [];
  const logs: string[] = [];
  const calls = { summarize: 0 };
  const brain = new HostBrain({
    managers: () => recs, emit: (e) => events.push(e), claudeBin: ["claude"], settings: MANAGERS_DEFAULTS, log: (l) => logs.push(l),
    summarize: async () => (calls.summarize++, { ops: [{ op: "add", section: "state", text: "on step 2" }], costUsd: 0.01, model: "haiku" }),
    installs: () => [], queueFile: join(home.home, "queue.jsonl"), now: () => T0, ...over,
  });
  disposers.push(() => brain.dispose());
  const h = brain.handlers() as Required<HostHandlers>;
  const idle = () => brain.checkpointer.whenIdle(KEY);
  const brainEvents = () => events.flatMap((e) => (e.type === "ev" && (e.ev as UiEvent).type === "system" ? [e.ev] : []));
  return { brain, recs, events, logs, calls, h, idle, brainEvents };
}

/** All sections empty except the given ones; ids keep an item in place. */
const sectionsOf = (over: Record<string, { id?: string; text: string; pinned?: boolean }[]>) =>
  Object.fromEntries(BRAIN_SECTIONS.map((s) => [s, over[s] ?? []]));
async function seed(h: Required<HostHandlers>, over: Parameters<typeof sectionsOf>[0] = { goal: [{ text: "Ship v0.6.1" }], tasks: [{ text: "Write hooks" }] }) {
  const cur = await h["brain.get"]({ key: KEY }, CTX);
  return h["brain.put"]({ key: KEY, sections: sectionsOf(over), etag: cur.etag }, CTX) as Promise<BrainView>;
}
const turnEnd = (managerId: string, contextPct?: number): HostEvent => ({
  type: "ev", managerId,
  ev: { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null, ...(contextPct === undefined ? {} : { contextPct }) },
});
const message = (managerId: string, tool: string): HostEvent => ({ type: "ev", managerId, ev: { type: "message", msgId: "m1", text: "done", toolUses: [{ id: "t1", name: tool, input: {} }] } });

describe("brain verbs", () => {
  test("get returns an empty view with an etag for a new key; an invalid key is not_found", async () => {
    const { h } = setup();
    const view = await h["brain.get"]({ key: KEY }, CTX);
    expect(view).toMatchObject({ key: KEY, updatedAt: null });
    expect(view.etag).toBeString();
    expect(() => h["brain.get"]({ key: "../x" }, CTX)).toThrow(expect.objectContaining({ reason: "not_found" }));
  });

  test("put diffs the sections into owner ops; a stale etag is 412, a bad shape 400", async () => {
    const { h } = setup();
    const first = await seed(h);
    expect(first.sections.goal.map((i) => i.text)).toEqual(["Ship v0.6.1"]);
    const goal = first.sections.goal[0]!;
    const next = await h["brain.put"]({ key: KEY, sections: sectionsOf({ goal: [{ id: goal.id, text: "Ship v0.6.2" }] }), etag: first.etag }, CTX);
    expect(next.sections.goal).toEqual([expect.objectContaining({ id: goal.id, text: "Ship v0.6.2" })]);
    expect(next.sections.tasks).toEqual([]);
    expect(() => h["brain.put"]({ key: KEY, sections: sectionsOf({}), etag: first.etag }, CTX)).toThrow(expect.objectContaining({ exitCode: BRAIN_STALE_CODE, reason: "conflict" }));
    expect(() => h["brain.put"]({ key: KEY, sections: { goal: "x" }, etag: next.etag }, CTX)).toThrow(expect.objectContaining({ reason: "invalid" }));
    expect(() => h["brain.put"]({ key: KEY, sections: sectionsOf({}), etag: 1 } as never, CTX)).toThrow(expect.objectContaining({ reason: "invalid" }));
  });

  test("history lists owner writes newest first, honouring limit", async () => {
    const { h } = setup();
    await seed(h);
    await seed(h, { goal: [{ text: "Another" }] });
    const all = await h["brain.history"]({ key: KEY }, CTX);
    expect(all.items).toHaveLength(2);
    expect(all.items.every((l) => l.source === "owner")).toBe(true);
    expect((await h["brain.history"]({ key: KEY, limit: 1 }, CTX)).items).toHaveLength(1);
  });

  test("item pins, unpins and undoes; unknown ids and actions are refused", async () => {
    const { h } = setup();
    const id = (await seed(h)).sections.tasks[0]!.id;
    expect((await h["brain.item"]({ key: KEY, id, action: "pin" }, CTX)).sections.tasks[0]!.pinned).toBe(true);
    expect((await h["brain.item"]({ key: KEY, id, action: "unpin" }, CTX)).sections.tasks[0]!.pinned).toBeFalsy();
    expect(() => h["brain.item"]({ key: KEY, id: "nope", action: "pin" }, CTX)).toThrow(expect.objectContaining({ reason: "not_found" }));
    expect(() => h["brain.item"]({ key: KEY, id, action: "drop" as never }, CTX)).toThrow(expect.objectContaining({ reason: "invalid" }));
    const [last] = (await h["brain.history"]({ key: KEY, limit: 1 }, CTX)).items;
    const undone = await h["brain.item"]({ key: KEY, action: "undo", ts: last!.ts }, CTX);
    expect(undone.sections.tasks[0]!.pinned).toBe(true); // the unpin is reverted
    expect(() => h["brain.item"]({ key: KEY, action: "undo" }, CTX)).toThrow(expect.objectContaining({ reason: "invalid" }));
  });

  test("checkpoint queues a forced run; no transcript yet and unknown managers say why", async () => {
    const { h, recs, idle, calls } = setup();
    recs.push(rec(), rec({ id: "m-none", transcriptPath: null }));
    expect(await h.checkpoint({ managerId: recs[0]!.id }, CTX)).toEqual({ queued: true });
    expect(await h.checkpoint({ managerId: recs[0]!.id }, CTX)).toEqual({ queued: false, reason: "coalesced" });
    expect(await h.checkpoint({ managerId: "m-none" }, CTX)).toEqual({ queued: false, reason: "no transcript yet" });
    expect(() => h.checkpoint({ managerId: "gone" }, CTX)).toThrow(expect.objectContaining({ reason: "not_found" }));
    await idle();
    expect(calls.summarize).toBe(1);
  });
});

describe("checkpoint triggers", () => {
  test("a turn that changed something checkpoints at its end and emits the brain system event", async () => {
    const { brain, recs, idle, calls, brainEvents } = setup();
    const m = rec();
    recs.push(m);
    brain.onEvent(turnEnd(m.id)); // nothing changed: no checkpoint
    await idle();
    expect(calls.summarize).toBe(0);
    brain.onEvent(message(m.id, "Edit"));
    brain.onEvent(turnEnd(m.id, 10));
    await idle();
    expect(calls.summarize).toBe(1);
    expect(brainEvents()).toEqual([{ type: "system", kind: "brain", text: "Brain updated · 1 changes" }]);
    expect(store.readBrain(KEY).sections.state.map((i) => i.text)).toEqual(["on step 2"]);
    expect(brain.healthFacts(m).contextPct).toBe(10);
  });

  test(`a turn ending at ${CONTEXT_CHECKPOINT_PCT}% context forces a checkpoint even without changes`, async () => {
    const { brain, recs, idle, calls } = setup();
    const m = rec();
    recs.push(m);
    brain.onEvent(turnEnd(m.id, CONTEXT_CHECKPOINT_PCT - 1));
    await idle();
    expect(calls.summarize).toBe(0);
    brain.onEvent(turnEnd(m.id, CONTEXT_CHECKPOINT_PCT));
    await idle();
    expect(calls.summarize).toBe(1);
    expect(store.readHistory(KEY)[0]).toMatchObject({ source: "checkpoint", trigger: "context" });
  });

  test("the context checkpoint fires once per crossing and re-arms when the fill drops or on compact", async () => {
    let t = T0;
    const { brain, recs, idle, calls } = setup({ now: () => t });
    const m = rec();
    recs.push(m);
    const fire = async (pct: number) => {
      t += 31_000; // past the 30 s coalescing window of forced triggers
      appendFileSync(m.transcriptPath!, JSON.stringify({ type: "assistant", uuid: `a${t}`, message: { content: [{ type: "text", text: "more work" }] } }) + "\n"); // a non-empty delta
      brain.onEvent(turnEnd(m.id, pct));
      await idle();
    };
    await fire(85);
    await fire(90);
    await fire(95);
    expect(calls.summarize).toBe(1); // still above 80: no storm
    await fire(40); // dropped: re-armed
    await fire(85);
    expect(calls.summarize).toBe(2);
    await fire(88);
    expect(calls.summarize).toBe(2);
    brain.onEvent({ type: "ev", managerId: m.id, ev: { type: "system", kind: "compact", text: "Context compacted" } });
    await fire(86);
    expect(calls.summarize).toBe(3);
  });

  test("exit checkpoints run normally but are skipped once beginClose() was called", async () => {
    const { brain, recs, idle, calls } = setup();
    const m = rec();
    recs.push(m);
    brain.onExit(m);
    await idle();
    expect(calls.summarize).toBe(1);
    brain.beginClose();
    brain.onExit(rec({ id: "22222222-2222-4333-8444-555555555555" }));
    await idle();
    expect(calls.summarize).toBe(1);
  });

  test("the hook queue drains on start and on demand; bad lines are skipped with a log", async () => {
    const { brain, idle, calls, logs } = setup();
    const S1 = "aaaaaaaa-2222-4333-8444-555555555555";
    const S2 = "bbbbbbbb-2222-4333-8444-555555555555";
    const line = (trigger: string, key: unknown = KEY, session = S1) =>
      JSON.stringify({ ts: "2026-11-25T10:00:00Z", session, transcript_path: projectTranscript(session), trigger, key });
    writeFileSync(join(home.home, "queue.jsonl"), `${line("pre-compact")}\n${line("stop", "bad key!")}\n`);
    brain.start();
    await idle();
    expect(calls.summarize).toBe(1);
    expect(logs.some((l) => l.includes(`skipped a line for session ${S1}`))).toBe(true);
    writeFileSync(join(home.home, "queue.jsonl"), `${line("session-end", KEY, S2)}\n${line("nonsense", KEY, S2)}\n`);
    expect(brain.drain()).toBe(1);
    await idle();
    expect(calls.summarize).toBe(2);
    expect(brain.drain()).toBe(0);
  });

  test("a queue line with a transcript outside claude projects, a traversal or a non-UUID session is rejected and logged", async () => {
    const { brain, idle, calls, logs } = setup();
    const S = "cccccccc-2222-4333-8444-555555555555";
    const base = { ts: "2026-11-25T10:00:00Z", trigger: "stop", key: KEY };
    const outside = transcript(`${S}.jsonl`); // exists, but not under projects/
    projectTranscript("dddddddd-2222-4333-8444-555555555555"); // makes projects/-p exist
    writeFileSync(join(home.claude, `${S}.jsonl`), "{}\n");
    const traversal = `${home.claude}/projects/-p/../../${S}.jsonl`; // test-only: a raw string, not normalised
    const lines = [
      { ...base, session: S, transcript_path: outside },
      { ...base, session: S, transcript_path: traversal },
      { ...base, session: "not-a-uuid", transcript_path: projectTranscript("not-a-uuid") },
    ];
    writeFileSync(join(home.home, "queue.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    expect(brain.drain()).toBe(0);
    await idle();
    expect(calls.summarize).toBe(0);
    expect(logs.filter((l) => l.includes("rejected a line"))).toHaveLength(3);
  });
});

describe("injection", () => {
  test("without lifecycle hooks the first turn carries the summary once and records meta.injected", async () => {
    const { brain, h } = setup();
    const view = await seed(h);
    const m = rec();
    const first = brain.firstTurn(m, "hello");
    expect(first).toStartWith("# Project brain (claude-manager)");
    expect(first).toContain("- Ship v0.6.1");
    expect(first).toEndWith("\n\nhello");
    expect(store.readMeta(KEY).injected).toEqual({ etag: view.etag, at: new Date(T0).toISOString() });
    expect(brain.firstTurn(m, "again")).toBe("again"); // a resumed session with an unchanged brain
  });

  test("with lifecycle hooks the turn is unchanged and meta.injected is written at the child's init", async () => {
    const installs = [{ scope: "user", hooks: ["SessionStart"], settingsPath: join(home.claude, "settings.json") }] as never;
    const { brain, h, recs } = setup({ installs: () => installs });
    const view = await seed(h);
    const m = rec();
    recs.push(m);
    expect(brain.firstTurn(m, "hello")).toBe("hello");
    expect(store.readMeta(KEY).injected).toBeUndefined();
    brain.onEvent({ type: "ev", managerId: m.id, ev: { type: "meta", sessionId: m.id, model: "haiku", toolsCount: 1, capabilities: [], cwd: m.cwd, unknown: 0 } });
    expect(store.readMeta(KEY).injected?.etag).toBe(view.etag);
  });

  test("recover brain starts a pinned manager whose takeover turn holds the open tasks", async () => {
    const { brain, h } = setup();
    const view = await seed(h, { goal: [{ text: "Ship v0.6.1" }], tasks: [{ text: "Write hooks" }, { text: "Split host.brain" }] });
    const old = rec({ pinned: true, status: "exited" });
    const fresh = rec({ id: "22222222-2222-4333-8444-555555555555", pinned: false, transcriptPath: null });
    const sent: { id: string; text: string }[] = [];
    const registry = {
      status: () => ({ manager: old }),
      start: async () => fresh,
      pin: (_id: string, on: boolean) => ({ ...fresh, pinned: on }),
      send: async (id: string, text: string) => void sent.push({ id, text }),
    };
    const handlers = buildHandlers({ registry, brain } as never);
    expect(await handlers.recover!({ managerId: old.id, how: "brain" }, CTX)).toMatchObject({ id: fresh.id, pinned: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.id).toBe(fresh.id);
    expect(sent[0]!.text).toContain("Open tasks:\n- Write hooks\n- Split host.brain");
    expect(sent[0]!.text).toContain("Last messages:\nuser: fix a.ts\nassistant: Edited a.ts [tool] Edit");
    expect(sent[0]!.text).toContain(TAKEOVER_TEXT);
    expect(store.readMeta(KEY).injected?.etag).toBe(view.etag);
    expect(brain.firstTurn(fresh, sent[0]!.text)).toBe(sent[0]!.text); // not injected twice
  });
});

describe("contextPctOf", () => {
  const window = (contextWindow: number) => ({ m: { contextWindow } });
  test("input + cache read + cache write over the reported window, one decimal, capped at 100", () => {
    expect(contextPctOf({ usage: { input_tokens: 1000, cache_read_input_tokens: 500, cache_creation_input_tokens: 500 }, modelUsage: window(10_000) })).toBe(20);
    expect(contextPctOf({ usage: { input_tokens: 1 }, modelUsage: window(3) })).toBe(33.3);
    expect(contextPctOf({ usage: { input_tokens: 50_000 }, modelUsage: window(10_000) })).toBe(100);
  });
  test("the last iteration counts; without a reported window the model's is estimated; no usage is null", () => {
    expect(contextPctOf({ usage: { input_tokens: 9999, iterations: [{ input_tokens: 1 }, { input_tokens: 2500 }] }, modelUsage: window(10_000) })).toBe(25);
    const estimated = contextWindow("claude-haiku-5-5", 100_000);
    expect(contextPctOf({ usage: { input_tokens: 100_000 } }, "claude-haiku-5-5")).toBe(Math.round((100_000 / estimated) * 1000) / 10);
    expect(contextPctOf({ usage: { input_tokens: 100_000 }, modelUsage: { "claude-haiku-5-5": {} } })).toBe(Math.round((100_000 / estimated) * 1000) / 10);
    expect(contextPctOf({})).toBeNull();
  });
});

describe("host end to end (fake claude)", () => {
  test("a turn with an Edit ends in a checkpoint and a Brain updated row for subscribers", async () => {
    const fixture = join(home.home, "edit-turn.jsonl");
    writeFileSync(fixture, [
      { __cue: "wait_user" },
      { type: "system", subtype: "init", cwd: "/PROJ", session_id: "{{SESSION_ID}}", tools: ["Edit"], model: "claude-haiku-5-5", capabilities: [], uuid: "i1" },
      { type: "assistant", message: { id: "msg_1", model: "claude-haiku-5-5", role: "assistant", content: [{ type: "text", text: "Edited a.ts" }, { type: "tool_use", id: "toolu_1", name: "Edit", input: {} }] }, session_id: "{{SESSION_ID}}", uuid: "a1" },
      { type: "result", subtype: "success", is_error: false, duration_ms: 5, total_cost_usd: 0, usage: { input_tokens: 10 }, modelUsage: {}, terminal_reason: "completed", session_id: "{{SESSION_ID}}", user_message_uuid: "{{USER_UUID}}" },
    ].map((l) => JSON.stringify(l)).join("\n") + "\n");
    const saved = process.env.FAKE_CLAUDE_FIXTURE;
    process.env.FAKE_CLAUDE_FIXTURE = fixture;
    disposers.push(() => (saved === undefined ? delete process.env.FAKE_CLAUDE_FIXTURE : (process.env.FAKE_CLAUDE_FIXTURE = saved)));
    let summarized = 0;
    const daemon: DaemonHandle = await startManagerHost({
      settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 },
      claudeVersion: async () => MIN_CLAUDE,
      registry: { claudeBin: ["bun", FAKE], timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, interruptAckMs: 500 } },
      brain: { summarize: async () => (summarized++, { ops: [{ op: "add", section: "state", text: "a.ts edited" }], costUsd: 0, model: "haiku" }), queueFile: join(home.home, "q.jsonl") },
    });
    disposers.push(() => daemon.shutdown("test"));
    const m = await hostCall<ManagerRecord>({ verb: "start", args: { cwd: project() } });
    const t = join(home.claude, "projects", m.projectKey, `${m.id}.jsonl`);
    mkdirSync(join(t, ".."), { recursive: true });
    writeFileSync(t, readFileSync(transcript(), "utf8"));
    const events: HostEvent[] = [];
    disposers.push(hostSubscribe(m.id, (e) => events.push(e)));
    await hostCall({ verb: "send", args: { managerId: m.id, text: "edit a.ts", uuid: crypto.randomUUID() } });
    const row = { type: "ev", managerId: m.id, ev: { type: "system", kind: "brain", text: "Brain updated · 1 changes" } };
    for (const deadline = Date.now() + 10_000; !events.some((e) => Bun.deepEquals(e, row)); await Bun.sleep(20)) {
      if (Date.now() > deadline) throw new Error(`no Brain updated row; events: ${JSON.stringify(events.map((e) => e.type))}`);
    }
    expect(summarized).toBe(1);
    expect(store.readBrain(m.brainKey).sections.state.map((i) => i.text)).toEqual(["a.ts edited"]);
  }, 20_000);
});

import { describe, expect, test } from "bun:test";
import type { WorkReason, WorkState } from "../src/board/work.state.ts";
import { buildNeeds, DISMISSED, NOT_A_PERMISSION, PUT_OFF, type NeedsSources } from "../src/needs/needs.build.ts";
import type { OwnerQuestion } from "../src/needs/needs.types.ts";
import type { FinishAsk } from "../src/tasks/tasks.finish.ts";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const iso = (t: number) => new Date(t).toISOString();
const NONE = new Map<string, number>();
const sources = (o: Partial<NeedsSources> = {}): NeedsSources => ({ approvals: [], requests: [], browsers: [], questions: [], parked: [], chats: [], friends: [], tools: [], jobs: [], finished: [], closed: [], partial: [], ...o });
const approval = (id: string, o: Partial<NeedsSources["approvals"][number]> = {}): NeedsSources["approvals"][number] =>
  ({ id, managerId: "m1", tool: "Bash", kind: "tool", input: { command: "ls" }, createdAt: iso(NOW - 1000), expiresAt: null, ...o });
const question = (id: number, o: Partial<OwnerQuestion> = {}): OwnerQuestion => ({
  id, managerId: "m1", project: "p", taskId: null, text: `question ${id}?`, recommend: null, options: [], pictures: [], source: "tool", askedAt: NOW - 1000, passed: 0, state: "open", answer: null, by: null, closedAt: null, why: null,
  deliveryUuid: null, deliveredAt: null, delivered: false, ...o,
});
const finished = (id: number, moved = NOW - 1000): FinishAsk => ({ id, key: `finished:${id}:${moved}`, managerId: "m1", project: "p", title: `request ${id}`, moved, why: "unverified" });
const chat = (id: string, state: WorkState, reason: WorkReason, o: { since?: number; detail?: string; resumes?: boolean } = {}) =>
  ({ id, resumes: o.resumes ?? false, view: { state, reason, since: o.since ?? NOW - 1000, workers: 0, asks: 0, ...(o.detail ? { detail: o.detail } : {}) } });

describe("order", () => {
  test("by kind first, whatever the age, and the oldest first inside a kind; the count is the cards", () => {
    const v = buildNeeds(sources({
      finished: [finished(1, 1)],
      jobs: [{ id: "j1", runId: "r1", subject: "nightly", timeout: false, managerId: null, at: 2 }],
      friends: [{ id: "d:1", name: "Budi", at: 3 }],
      chats: [chat("m2", "paused", "budget", { since: 4 }), chat("m3", "failed", "crash", { since: 5 })],
      questions: [question(8, { askedAt: 7 }), question(9, { askedAt: 6 })],
      browsers: [{ id: "b1", managerId: "m1", name: "coder's browser", agent: "coder", why: "log in", at: 8 }],
      requests: [{ id: "p1", reasons: ["old", "needs npm"], createdAt: iso(10) }],
      approvals: [approval("a1", { createdAt: iso(9) })],
    }), NONE, NOW);
    expect(v.items.map((i) => i.key)).toEqual(["approval:a1", "policy:p1", "browser:b1:8", "question:9", "question:8", "crash:m3:5", "budget:m2:4", "friend:d:1", "job:j1:r1", "finished:1:1"]);
    expect(v).toMatchObject({ at: NOW, count: 10, later: 0, partial: [] });
    expect(v.items[1]).toMatchObject({ kind: "approval", title: "needs npm", managerId: null });
    expect(v.items.filter((i) => i.tone === "danger").map((i) => i.kind)).toEqual(["crash", "job"]);
    expect(v.items.filter((i) => i.canSnooze).map((i) => i.kind)).toEqual(["question", "question", "budget", "friend", "finished"]);
  });

  test("a chat that works, sleeps, was stopped by him or goes on by itself is not on the list", () => {
    const quiet = [chat("a", "working", "turn"), chat("b", "paused", "asleep"), chat("c", "paused", "stopped"), chat("d", "paused", "resuming"), chat("e", "waiting", "question"), chat("f", "idle", "ready"), chat("g", "paused", "connection", { resumes: true })];
    expect(buildNeeds(sources({ chats: quiet }), NONE, NOW).items).toEqual([]);
    expect(buildNeeds(sources({ chats: [chat("g", "paused", "connection")] }), NONE, NOW).items[0]).toMatchObject({ kind: "budget", title: "No usable connection" });
  });
});

describe("grouping", () => {
  test("equal approvals of one chat are one card with every key; another chat, tool or input is its own", () => {
    const v = buildNeeds(sources({ approvals: [
      approval("a1", { createdAt: iso(1), expiresAt: iso(900) }), approval("a2", { createdAt: iso(2), expiresAt: iso(800) }),
      approval("b1", { managerId: "m2", createdAt: iso(3) }), approval("c1", { tool: "Read", createdAt: iso(4) }), approval("d1", { input: { command: "ls -a" }, createdAt: iso(5) }),
    ] }), NONE, NOW);
    expect(v.items.map((i) => i.keys)).toEqual([["approval:a1", "approval:a2"], ["approval:b1"], ["approval:c1"], ["approval:d1"]]);
    expect(v.items[0]).toMatchObject({ key: "approval:a1", managerId: "m1", title: "Bash wants your approval", detail: "ls", expiresAt: 800, canSnooze: false });
    expect(v.count).toBe(4);
  });

  test("blocking questions are never merged, nor filed ones", () => {
    const ask = (id: string) => approval(id, { kind: "question", tool: "AskUserQuestion", input: { questions: [{ question: "Which colour?", options: [] }] } });
    const v = buildNeeds(sources({ approvals: [ask("a"), ask("b")], questions: [question(1, { text: "Same?" }), question(2, { text: "Same?" })] }), NONE, NOW);
    expect(v.items.map((i) => i.title)).toEqual(["Which colour?", "Which colour?", "Same?", "Same?"]);
  });

  test("a question carries the page it is about; without one its item has no such key", () => {
    const v = buildNeeds(sources({ questions: [question(1, { place: "#/workspace?card=telegram" }), question(2, { place: null }), question(3)] }), NONE, NOW);
    expect(v.items.map((i) => ["place" in i, i.place])).toEqual([[true, "#/workspace?card=telegram"], [false, undefined], [false, undefined]]);
  });

  test("finished requests are one card for each manager, with its own keys", () => {
    const of = (managerId: string, id: number) => ({ ...finished(id, id), managerId });
    const v = buildNeeds(sources({ finished: [of("m1", 1), of("m2", 2), of("m1", 3), of("m2", 4)] }), NONE, NOW);
    expect(v.items.map((i) => [i.managerId, i.keys, i.title])).toEqual([
      ["m1", ["finished:1:1", "finished:3:3"], "2 requests look finished"],
      ["m2", ["finished:2:2", "finished:4:4"], "2 requests look finished"],
    ]);
  });

  test("one manager's finished requests are one card, and so are the chats one pause holds", () => {
    const v = buildNeeds(sources({ finished: [1, 2, 3, 4, 5, 6, 7].map((n) => finished(n, n)), chats: [chat("m1", "paused", "budget", { since: 1 }), chat("m2", "paused", "budget", { since: 2 })] }), NONE, NOW);
    expect(v.count).toBe(2);
    expect(v.items[0]).toMatchObject({ title: "Paused by budget: 2 chats", managerId: null, keys: ["budget:m1:1", "budget:m2:2"] });
    expect(v.items[1]).toMatchObject({ title: "7 requests look finished", managerId: "m1", taskId: null, detail: "request 1\nrequest 2\nrequest 3\nrequest 4\nrequest 5\n+2 more" });
    expect(v.items[1]!.keys).toHaveLength(7);
  });
});

describe("put off", () => {
  test("a snoozed item is counted as later until its time, then it is back", () => {
    const s = sources({ questions: [question(1), question(2)] });
    const until = new Map([["question:1", NOW + 10]]);
    expect(buildNeeds(s, until, NOW)).toMatchObject({ count: 1, later: 1 });
    expect(buildNeeds(s, until, NOW + 9).count).toBe(1);
    expect(buildNeeds(s, until, NOW + 10)).toMatchObject({ count: 2, later: 0 });
  });

  test("what he put off is named, soonest back first, with secrets masked; a dismissed one is not", () => {
    const s = sources({ questions: [question(1, { text: "Use API_TOKEN=supersecretvalue?" }), question(2), question(3)], finished: [finished(4), finished(5)] });
    const until = new Map([["question:1", NOW + 20], ["question:2", NOW + 10], ["question:3", DISMISSED], [finished(4).key, NOW + 30], [finished(5).key, NOW + 25]]);
    const v = buildNeeds(s, until, NOW);
    expect(v.laterItems).toEqual([
      { keys: ["question:2"], title: "question 2?", until: NOW + 10 }, { keys: ["question:1"], title: expect.not.stringContaining("supersecret"), until: NOW + 20 },
      { keys: [finished(4).key, finished(5).key], title: "2 requests look finished", say: { code: "finished-many", facts: { count: 2 } }, until: NOW + 25 },
    ]);
    expect(v.later).toBe(3);
  });

  test("the finished card put off as a whole is one later; a new one shows by itself", () => {
    const old = [finished(1), finished(2)];
    const until = new Map(old.map((f) => [f.key, NOW + 10]));
    expect(buildNeeds(sources({ finished: old }), until, NOW)).toMatchObject({ count: 0, later: 1 });
    expect(buildNeeds(sources({ finished: [...old, finished(3)] }), until, NOW).items.map((i) => i.title)).toEqual(["request 3"]);
  });

  test("dismissed is gone without a trace, until the thing itself changes", () => {
    const off = new Map([["crash:m1:5", DISMISSED], ["job:j1:r1", DISMISSED]]);
    const job = { id: "j1", runId: "r1", subject: "nightly", timeout: true, managerId: null, at: 1 };
    expect(buildNeeds(sources({ chats: [chat("m1", "failed", "crash", { since: 5 })], jobs: [job] }), off, NOW)).toMatchObject({ count: 0, later: 0 });
    const again = buildNeeds(sources({ chats: [chat("m1", "failed", "turn-failed", { since: 6 })], jobs: [{ ...job, runId: "r2" }] }), off, NOW);
    expect(again.items.map((i) => i.title)).toEqual(["The last turn failed", "Job timed out: nightly"]);
  });

  test("an approval and a browser can never be put off", () => {
    expect(PUT_OFF.approval).toEqual({ later: false, dismiss: false });
    expect(PUT_OFF.browser).toEqual({ later: false, dismiss: false });
  });
});

describe("texts", () => {
  test("a question about a push says that the answer allows none; an ordinary one says nothing", () => {
    const detail = (text: string) => buildNeeds(sources({ questions: [question(1, { text })] }), NONE, NOW).items[0]!.detail;
    for (const t of ["Boleh saya push ke main?", "Deploy sekarang?", "Kapan mau di-deploy?", "Shall I tag v3?", "Rilis hari ini?", "May I merge it?"]) expect([t, detail(t)]).toEqual([t, NOT_A_PERMISSION]);
    for (const t of ["Which colour?", "Is the stage ready?", "Pakai bahasa apa?"]) expect([t, detail(t)]).toEqual([t, undefined]);
  });

  test("a crash says what happened, never only \"crash\"", () => {
    const detail = (d?: string) => buildNeeds(sources({ chats: [chat("m1", "failed", "crash", d === undefined ? {} : { detail: d })] }), NONE, NOW).items[0]!.detail;
    for (const d of [undefined, "crash", "ok"]) expect([d, detail(d)]).toEqual([d, "Claude Code closed by itself. Your conversation is saved."]);
    expect(detail("crash: out of memory")).toBe("Claude Code closed by itself: out of memory");
    expect(detail("missing-transcript")).toBe("Claude Code no longer has this conversation.");
    expect(detail("the host stopped while it was working")).toBe("the host stopped while it was working");
  });

  test("secrets are masked, control and invisible characters go, and a long text is cut", () => {
    const v = buildNeeds(sources({
      approvals: [approval("a", { input: { command: "curl -H 'Authorization: Bearer abcdef0123456789abcdef' x" } })],
      chats: [chat("m1", "failed", "crash", { detail: "API_TOKEN=supersecretvalue failed\nnext‮ line" })],
      parked: [{ id: 4, managerId: "m1", title: "x".repeat(500), status: "todo", why: null, at: 1 }],
    }), NONE, NOW);
    expect(JSON.stringify(v)).not.toContain("abcdef0123456789");
    expect(JSON.stringify(v)).not.toContain("supersecretvalue");
    expect(v.items.find((i) => i.kind === "crash")!.detail).toMatch(/failed next line$/);
    expect(v.items.find((i) => i.key === "task:4")!.title).toHaveLength(300);
  });

  test("a source that could not be read is named once, so 0 is not all clear", () => {
    expect(buildNeeds(sources({ partial: ["finished", "question", "question"] }), NONE, NOW)).toMatchObject({ count: 0, partial: ["question", "finished"] });
  });
});

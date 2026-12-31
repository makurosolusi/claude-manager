import { expect, test } from "bun:test";
import { STUCK_LIVE_MS, STUCK_MS } from "../src/board/work.state.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { attention, inboxSuggestion } from "../src/web/lib/tasks.signals.ts";
import { cardTitle, fileWords } from "../src/web/lib/tasks.docs.ts";
import { boardKey, pageKey } from "../src/web/lib/tasks.board.keys.ts";
import { REVIEW_STALE_MS, type InboxItem, type TaskListItem } from "../src/tasks/tasks.types.ts";

const NOW = 100 * REVIEW_STALE_MS;
const MIN = 60_000;
const item = (id: number, over: Partial<TaskListItem> = {}): TaskListItem => ({
  id, parentId: null, project: "/p", cwd: "/p", managerId: "m1", scope: "m1:0", title: `Task ${id}`, body: "", status: "todo", why: null, priority: 2, source: "manager", extId: null,
  assigneeName: null, assigneeRole: null, assigneeModel: null, estMin: null, estTokens: null, branch: null, unverified: false, createdAt: 0, updatedAt: NOW - MIN, startedAt: null, doneAt: null,
  runs: 0, tokens: null, subtasks: 0, subtasksDone: 0, ...over,
});
const msg = (id: number, text: string, over: Partial<InboxItem> = {}): InboxItem => ({ id, managerId: "m1", project: "/p", cwd: "/p", channel: "web", msgUuid: `u${id}`, text, at: NOW - id, state: "open", taskId: null, nudgedAt: null, filedAt: null, filedBy: null, ...over });

test("an inbox message that repeats an open task suggests Merge, a question mark a question, else File with a title", () => {
  const open = [item(12, { title: "Add login page" }), item(13, { title: "Fix the export button" })];
  expect(inboxSuggestion("please add the login page with google", open)).toEqual({ action: "merge", into: { id: 12, title: "Add login page" } });
  expect(inboxSuggestion("Why is the build so slow?", open)).toEqual({ action: "question" });
  expect(inboxSuggestion("Make the sidebar narrower. It wastes space.", open)).toEqual({ action: "file", title: "Make the sidebar narrower" });
});

test("attention lists reviews, inbox, stuck, over estimate and unassigned, most urgent first", () => {
  const items = [
    item(1, { status: "review", updatedAt: NOW - REVIEW_STALE_MS - 1 }),
    item(2, { status: "in_progress", runs: 0, updatedAt: NOW - STUCK_MS - 1 }),
    item(3, { status: "in_progress", runs: 1, startedAt: NOW - 50 * MIN, estMin: 30 }),
    item(4, { status: "todo", managerId: null }),
    item(5, { status: "review", kind: "plan", doc: "docs/plans/x.md" }), // a doc card never needs the owner here
    item(6, { status: "in_progress", runs: 1, startedAt: NOW - 20 * MIN, estMin: 30 }), // within 1.5x
    item(7, { status: "done", managerId: null }),
    item(8, { status: "review", assigneeName: "owner" }), // waits for his check, in "Needs you"
  ];
  const got = attention(items, [msg(1, "Add a thing to the page"), msg(2, "old", { state: "filed" })], NOW);
  expect(got.map((a) => a.key)).toEqual(["review:1", "inbox:1", "stuck:2", "over:3", "unassigned:4"]);
  expect(got[0]!.reason).toContain("merge was not seen");
  expect(got.find((a) => a.kind === "over")!.reason).toBe("Over estimate: 50 min of 30 min");
  expect(got.find((a) => a.kind === "unassigned")!.reason).toBe("Nobody was told");
  expect(attention([], [], NOW)).toEqual([]);
});

test("a request of his over its planned minutes is not on the list; a step of it is", () => {
  const over = { status: "in_progress", source: "owner", runs: 1, startedAt: NOW - 50 * MIN, estMin: 15 } as const;
  expect(attention([item(1, { ...over, kind: "request" }), item(2, { ...over, parentId: 1 })], [], NOW).map((a) => a.key)).toEqual(["over:2"]);
});

test("cases 11 and 13: a review row follows the host's flag, and without the field guesses from the manager", () => {
  const row = (over: Partial<TaskListItem>) => attention([item(1, { status: "review", source: "owner", ...over })], [], NOW)[0]!;
  const his = row({ yourCheck: true });
  expect(his).toMatchObject({ reason: "Ready for your check" });
  expect(his).not.toHaveProperty("quiet");
  expect(row({ yourCheck: false })).toMatchObject({ reason: "Finished. The manager checks it.", quiet: true });
  expect(row({ yourCheck: false, managerId: null })).toMatchObject({ quiet: true });
  expect(row({ managerId: null })).not.toHaveProperty("quiet");
  expect(row({})).toMatchObject({ quiet: true });
});

test("a review row says who checks it: his own request is his, stale or not; other work is the manager's", () => {
  const said = (over: Partial<TaskListItem>) => attention([item(1, { status: "review", ...over })], [], NOW)[0]!.reason;
  const stale = NOW - REVIEW_STALE_MS - 1;
  expect(said({ source: "owner", managerId: null })).toBe("Ready for your check");
  expect(said({ source: "owner", managerId: null, kind: "request", updatedAt: stale, assigneeName: "ann" })).toBe("Ready for your check");
  expect(said({ source: "owner", updatedAt: stale })).toBe("Finished. The manager checks it.");
  expect(said({})).toBe("Finished. The manager checks it.");
  expect(said({ source: "owner", parentId: 9, assigneeName: "ann" })).toBe("Ann finished. The manager checks it.");
  expect(said({ updatedAt: stale })).toContain("merge was not seen");
  setCurrentLang("id");
  try {
    expect(said({ source: "owner", managerId: null })).toBe("Siap Anda periksa");
    expect(said({})).toBe("Selesai. Manager sedang memeriksanya.");
    expect(said({ waitsOnYou: true })).toBe("Selesai. Menunggu jawaban Anda.");
  } finally {
    setCurrentLang("en");
  }
});

test("a fresh in-progress task or one a worker ran is not stuck", () => {
  expect(attention([item(1, { status: "in_progress", updatedAt: NOW - MIN })], [], NOW)).toEqual([]);
  expect(attention([item(1, { status: "in_progress", runs: 2, updatedAt: NOW - STUCK_MS - 1 })], [], NOW)).toEqual([]);
});

test("stuck: no live worker idle over STUCK_MS, or a live worker silent over STUCK_LIVE_MS", () => {
  const run = (endedAt: number | null) => ({ name: "w", role: "coder", model: "opus", wstatus: "running", startedAt: NOW - 90 * MIN, endedAt, outcome: null });
  const stuck = (over: Partial<TaskListItem>) => attention([item(1, { status: "in_progress", runs: 1, ...over })], [], NOW).map((a) => a.reason);
  expect(stuck({ updatedAt: NOW - STUCK_MS - MIN, lastRun: run(NOW - STUCK_MS) })).toEqual(["In progress, no helper running for 16 min"]);
  expect(stuck({ updatedAt: NOW - STUCK_MS - MIN, lastRun: run(null) })).toEqual([]); // a live worker gets longer
  expect(stuck({ updatedAt: NOW - STUCK_LIVE_MS - MIN, lastRun: run(null) })).toEqual(["Helper running, no update for 1 hour"]);
  expect(stuck({ updatedAt: NOW - STUCK_MS - MIN, runs: 0, lastRun: null })).toEqual(["In progress, no helper running for 16 min"]);
  setCurrentLang("id");
  try {
    expect(stuck({ updatedAt: NOW - 28_337 * MIN, runs: 0, lastRun: null })).toEqual(["Sedang dikerjakan, tanpa helper selama 19 hari"]);
  } finally {
    setCurrentLang("en");
  }
});

test("card titles: a doc titled by its path reads as words, a leading task id goes", () => {
  expect(fileWords("docs/plans/tasks-ux_t122.md")).toBe("Tasks ux t122");
  expect(cardTitle({ title: "docs/research/model-cost.md", doc: "docs/research/model-cost.md" })).toBe("Model cost");
  expect(cardTitle({ title: "T-4 Add login", doc: null })).toBe("Add login");
  expect(cardTitle({ title: "Ship the release", doc: "docs/plans/release.md" })).toBe("Ship the release");
});

test("keys: a and b accept or send back a Review card only; / and n work unless typing", () => {
  const cols = [[item(1, { status: "review" })], [item(2)]];
  expect(boardKey(cols, ["review", "todo"], 1, "a", false)).toEqual({ kind: "status", id: 1, to: "done" });
  expect(boardKey(cols, ["review", "todo"], 1, "b", false)).toEqual({ kind: "status", id: 1, to: "in_progress" });
  expect(boardKey(cols, ["review", "todo"], 2, "a", false)).toBeNull();
  const at = (tag: string, over = {}) => ({ tag, editable: false, mod: false, ...over });
  expect(pageKey("/", at("BODY"))).toBe("search");
  expect(pageKey("n", at("A"))).toBe("new");
  expect(pageKey("n", at("INPUT"))).toBeNull();
  expect(pageKey("n", at("DIV", { editable: true }))).toBeNull();
  expect(pageKey("/", at("BODY", { mod: true }))).toBeNull();
  expect(pageKey("x", at("BODY"))).toBeNull();
});

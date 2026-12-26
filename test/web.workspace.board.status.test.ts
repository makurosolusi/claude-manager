import { describe, expect, test } from "bun:test";
import { boardBrief, cardFacts, nextCard, statusColumns, type BoardFeed, type CardFacts } from "../src/web/lib/workspace.board.status.ts";
import { parsePrefs } from "../src/web/lib/workspace.sidebar.use.ts";
import type { ChatLine, ProjectNode } from "../src/web/lib/workspace.sidebar.model.ts";
import type { NeedItem } from "../src/needs/needs.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { WorkerView } from "../src/host/workers.types.ts";

const chat = (id: string, state: string, extra: Partial<ChatLine> & { since?: number; workers?: number } = {}): ChatLine =>
  ({ id, at: "2026-06-01T00:00:00Z", unread: false, agent: "manager", ...extra, state: { state, reason: "turn", since: extra.since ?? null, workers: extra.workers ?? 0, asks: 0 } }) as ChatLine;
const node = (name: string, chats: ChatLine[] = [], extra: Partial<ProjectNode> = {}): ProjectNode =>
  ({ root: { id: `/p/${name}`, name, path_display: `~/p/${name}` }, pinned: false, chats, worktrees: [], hiddenNodes: [], at: chats[0]?.at ?? null, ...extra }) as unknown as ProjectNode;
const feed = (extra: Partial<BoardFeed> = {}): BoardFeed => ({ live: [], workers: {}, fresh: true, ...extra });
const need = (managerId: string, kind: NeedItem["kind"], at = 10): NeedItem => ({ key: `${kind}:${managerId}`, keys: [], kind, at, managerId, taskId: null, title: "Which colour?", tone: "warning", canSnooze: true });
const worker = (startedAt: string, status: WorkerView["status"] = "running") => ({ startedAt, status, description: "Fix the login", type: "coder" }) as WorkerView;
const facts = (n: ProjectNode, f = feed(), needs: NeedItem[] = []) => cardFacts(n, f, needs);

describe("cardFacts", () => {
  test("a need or a stuck chat outranks working, which outranks ready", () => {
    const all = node("x", [chat("w", "working"), chat("u", "idle", { unread: true })]);
    expect(facts(all).status).toBe("working");
    const asked = facts(all, feed(), [need("u", "question")]);
    expect([asked.status, asked.act?.kind, asked.act?.chat, asked.since]).toEqual(["needs", "answer", "u", 10]);
    expect(facts(node("x", [chat("a", "waiting"), chat("w", "working")])).status).toBe("needs");
    const failed = facts(node("x", [chat("a", "failed")]));
    expect([failed.status, failed.failed, failed.act?.kind]).toEqual(["needs", true, "open"]);
    expect(facts(node("x", [chat("a", "idle")]), feed(), [need("a", "approval")]).act?.kind).toBe("allow");
  });
  test("an approval for a chat that asked a question is answered, not allowed", () => {
    const asked = chat("a", "waiting");
    asked.state.reason = "question";
    expect(facts(node("x", [asked]), feed(), [need("a", "approval")]).act?.kind).toBe("answer");
  });
  test("a finished need or an unread chat is ready to check", () => {
    expect(facts(node("x", [chat("u", "idle", { unread: true })])).act).toEqual({ kind: "check", chat: "u" });
    const done = facts(node("x", [chat("a", "idle")]), feed(), [need("a", "finished")]);
    expect([done.status, done.ready, done.act?.need?.kind]).toEqual(["ready", 1, "finished"]);
  });
  test("nothing says working from a list read before this page load", () => {
    const f = facts(node("x", [chat("w", "working", { workers: 2 })]), feed({ fresh: false, workers: { w: [worker("2026-06-01T00:00:00Z")] } }));
    expect([f.status, f.helpers, f.since, f.now]).toEqual(["quiet", 0, null, null]);
  });
  test("what it does now is the step without its task number, else the helper's words; elapsed is the oldest running helper", () => {
    const workers = { w: [worker("2026-06-01T00:05:00Z"), worker("2026-06-01T00:01:00Z"), worker("2026-05-01T00:00:00Z", "completed")] };
    const n = node("x", [chat("w", "working", { workers: 2 })]);
    const row = { id: "w", board: { step: "T-12 Write the tests", total: 5, done: 2 } } as ManagerRow;
    const f = facts(n, feed({ live: [row], workers }));
    expect([f.now, f.since, f.helpers, f.open]).toEqual(["Write the tests", Date.parse("2026-06-01T00:01:00Z"), 2, 3]);
    expect(facts(n, feed({ workers })).now).toBe("Fix the login");
    expect(facts(n).now).toBeNull();
  });
  test("a paused chat leads its quiet card with the restart time; a stopped one is not paused", () => {
    const held = chat("p", "paused", { at: "2026-05-01T00:00:00Z" });
    held.state.reason = "resuming";
    const rows = [{ id: "p", resumeAt: "2026-06-01T01:00:00Z" } as ManagerRow];
    const f = facts(node("x", [chat("n", "idle"), held]), feed({ live: rows }));
    expect([f.status, f.lead?.id, f.paused]).toEqual(["quiet", "p", { until: Date.parse("2026-06-01T01:00:00Z") }]);
    expect(boardBrief([f]).paused).toBe(1);
    expect(facts(node("x", [held])).paused).toEqual({ until: null });
    held.state.reason = "stopped";
    expect(facts(node("x", [held])).paused).toBeNull();
  });
  test("worktree chats count, Central's do not", () => {
    const tree = node("x", [], { worktrees: [node("x-wt", [chat("w", "working")])] });
    expect(facts(tree).status).toBe("working");
    expect(facts(node("x", [chat("c", "waiting", { agent: "central" })])).status).toBe("quiet");
  });
});

const card = (name: string, status: CardFacts["status"], extra: Partial<CardFacts> = {}, pinned = false) =>
  ({ node: node(name, [], { pinned }), status, since: null, at: null, ...extra }) as CardFacts;

describe("columns and brief", () => {
  const cards = [
    card("a", "quiet", { at: "2026-06-01T00:00:00Z" }), card("b", "quiet", { at: "2026-06-03T00:00:00Z" }), card("p", "quiet", { at: "2026-05-01T00:00:00Z" }, true),
    card("late", "needs", { since: 20 }), card("early", "needs", { since: 5 }),
  ];
  test("empty columns are left out; waiting longest first, else pinned then newest; search filters", () => {
    expect(statusColumns(cards, "").map((c) => [c.id, c.cards.map((x) => x.node.root.name)])).toEqual([["needs", ["early", "late"]], ["quiet", ["p", "b", "a"]]]);
    expect(statusColumns(cards, "late").map((c) => c.id)).toEqual(["needs"]);
  });
  test("offers what waits first, else the last used", () => {
    expect(boardBrief(cards)).toMatchObject({ needs: 2, working: 0, ready: 0, first: { node: { root: { name: "early" } } } });
    expect(boardBrief(cards.slice(0, 3)).first?.node.root.name).toBe("b");
    expect(boardBrief([]).first).toBeNull();
  });
});

test("arrows move within and between columns and stop at the edges", () => {
  const cols = [["a", "b", "c"], ["d"]];
  expect([nextCard(cols, "a", "ArrowDown"), nextCard(cols, "c", "ArrowRight"), nextCard(cols, "d", "ArrowLeft")]).toEqual(["b", "d", "a"]);
  expect([nextCard(cols, "a", "ArrowUp"), nextCard(cols, "d", "ArrowRight"), nextCard(cols, "a", "Home")]).toEqual([null, null, null]);
});

test("the board view is remembered and starts on Status", () => {
  expect(parsePrefs(null).boardView).toBe("status");
  expect(parsePrefs('{"boardView":"tag"}').boardView).toBe("tag");
  expect(parsePrefs('{"boardView":"nope"}').boardView).toBe("status");
});

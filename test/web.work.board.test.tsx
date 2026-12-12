import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, BoardSummary, Card } from "../src/board/board.types.ts";
import { WorkBoard } from "../src/web/components/work.board.tsx";
import { cardLabel, WorkCard } from "../src/web/components/work.card.tsx";
import { chatGlyph } from "../src/web/components/workspace.projects.row.tsx";
import { boardLineOf } from "../src/web/lib/board.line.ts";
import { cardIsStale, CARD_RETRY_MS, loadBoard } from "../src/web/lib/board.client.ts";
import { mergeOverview, NO_BOARD, progressOf, type RemoteBoards } from "../src/web/lib/work.overview.ts";
import { crumbs } from "../src/web/lib/shell.routes.ts";
import type { ChatLine } from "../src/web/lib/workspace.sidebar.model.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";

const T0 = Date.parse("2026-12-12T10:00:00Z");
const card = (over: Partial<Card> = {}): Card => ({ at: new Date(T0).toISOString(), state: "done", done: ["Reply only"], debt: [], next: [], open: 0, ...over });
const board = (over: Partial<Board> = {}): Board => ({ managerId: "m1", at: new Date(T0).toISOString(), now: [], steps: [], debt: [], card: null, ...over });
const sum = (over: Partial<BoardSummary> = {}): BoardSummary => ({ line: "coder: running", step: "T-1 fix", done: 3, total: 8, stalled: false, debt: 0, card: null, ...over });
const row = (id: string, board?: BoardSummary, name?: string, cwd = "/x") => ({ id, name, board, cwd }) as unknown as ManagerRow;
const remote = (name: string, managers: RemoteBoards["managers"], over: Partial<RemoteBoards> = {}): RemoteBoards =>
  ({ name, alias: "", label: name, port: 5858, tunnelOn: true, managers, ...over });

test("overview merges local and remote rows, stalled first, remote rows link through the tunnel", () => {
  const rows = mergeOverview([row("a", sum(), "alpha"), row("b", sum({ stalled: true }), "beta")], [remote("lab", [{ id: "c", name: "gamma", board: sum({ debt: 2, card: "done-debt" }) }], { alias: "Lab" })]);
  expect(rows.map((r) => r.name)).toEqual(["beta", "alpha", "gamma"]);
  const gamma = rows[2]!;
  expect(gamma).toMatchObject({ machine: "Lab", remote: true, managerId: "c" });
  expect(gamma.href).toBe("http://lab.localhost:5858/#/workspace?chat=c&board=1");
  expect(rows[1]!.href).toBe("#/workspace?chat=a&board=1");
  expect(progressOf(rows[1]!.board)).toBe("3/8");
});

test("a local row links to its project root, the deepest root holding the chat's folder", () => {
  const roots = [{ id: "/p", name: "p", path_display: "/p" }, { id: "/p/wt", name: "wt", path_display: "/p/wt" }];
  const rows = mergeOverview([row("a", sum(), "alpha", "/p/wt/src"), row("b", sum(), "beta", "/other")], [], roots);
  expect(rows[0]!.href).toBe("#/workspace?root=%2Fp%2Fwt&chat=a&board=1");
  expect(rows[1]!.href).toBe("#/workspace?chat=b&board=1");
});

test("an old or silent node shows a dash row, a node with no managers shows none, a remote without a tunnel has no link", () => {
  const rows = mergeOverview([], [remote("old", undefined), remote("empty", []), remote("down", [{ id: "d", name: "" }], { tunnelOn: false })]);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ machine: "old", name: NO_BOARD, board: null, href: null });
  expect(rows[1]).toMatchObject({ name: "d", board: null, href: null });
  expect(progressOf(null)).toBe(NO_BOARD);
  expect(progressOf(sum({ total: 0 }))).toBe(NO_BOARD);
});

test("a card is stale only when a turn ended and the board shows no card or the one it showed before, never by the browser clock", () => {
  expect(cardIsStale(board(), null)).toBe(false);
  expect(cardIsStale(board({ card: card() }), null)).toBe(false);
  expect(cardIsStale(board(), { cardAt: null })).toBe(true);
  expect(cardIsStale(board({ card: card() }), { cardAt: card().at })).toBe(true);
  expect(cardIsStale(board({ card: card() }), { cardAt: null })).toBe(false);
  expect(cardIsStale(board({ card: card({ at: "2026-12-12T10:00:05Z" }) }), { cardAt: card().at })).toBe(false);
});

test("loadBoard retries once after 2 s when the card did not change since the turn ended, and returns the second answer", async () => {
  const waits: number[] = [];
  const answers = [board(), board({ card: card() })];
  let calls = 0;
  const got = await loadBoard(async () => answers[calls++]!, { cardAt: null }, async (ms) => { waits.push(ms); });
  expect(calls).toBe(2);
  expect(waits).toEqual([CARD_RETRY_MS]);
  expect(got.card?.state).toBe("done");
});

test("loadBoard does not retry a fresh card, nor a read with no turn end, and retries only once", async () => {
  let calls = 0;
  const never = async () => { throw new Error("must not wait"); };
  await loadBoard(async () => { calls++; return board({ card: card() }); }, { cardAt: null }, never);
  await loadBoard(async () => { calls++; return board({ card: card({ at: "2026-12-12T10:00:05Z" }) }); }, { cardAt: card().at }, never);
  await loadBoard(async () => { calls++; return board(); }, null, never);
  expect(calls).toBe(3);
  calls = 0;
  const waits: number[] = [];
  const got = await loadBoard(async () => { calls++; return board(); }, { cardAt: null }, async (ms) => { waits.push(ms); });
  expect(calls).toBe(2);
  expect(waits).toHaveLength(1);
  expect(got.card).toBeNull();
});

test("card colours and headlines: green Done, amber Done with N debt, neutral Still open: N", () => {
  expect(cardLabel("done", 0, 0)).toEqual({ title: "Done", tone: "success" });
  expect(cardLabel("done-debt", 2, 0)).toEqual({ title: "Done, with 2 debt", tone: "warning" });
  expect(cardLabel("open", 0, 3)).toEqual({ title: "Still open: 3", tone: "neutral" });
  expect(cardLabel("open", 0, 0).title).toBe("Still open");
  const html = (c: Card) => renderToStaticMarkup(createElement(WorkCard, { card: c }));
  expect(html(card())).toContain("text-tone-success-fg");
  const debt = html(card({ state: "done-debt", debt: [{ kind: "unpushed", text: "2 commits not pushed" }], next: ["push"] }));
  expect(debt).toContain("Done, with 1 debt");
  expect(debt).toContain("text-tone-warning-fg");
  expect(debt).toContain("2 commits not pushed");
  expect(debt).toContain("push");
  const open = html(card({ state: "open", next: ["a"], open: 2 }));
  expect(open).toContain("Still open: 2");
  expect(open).toContain("text-tone-neutral-fg");
});

const chat = (over: Partial<ChatLine> = {}): ChatLine => ({ id: "m1", sessionId: "m1", title: "t", status: "idle", at: null, unread: false, pinned: false, ...over }) as ChatLine;

test("the sidebar glyph carries the board line as hover title and accessible name, whatever the status", () => {
  const line = 'coder: running "bun test" 12/45m · 3/8 · 2 debt';
  for (const status of ["working", "needs_you", "starting", "waiting"] as const) {
    const html = renderToStaticMarkup(chatGlyph(chat({ status }), undefined, line));
    expect(html).toContain(`aria-label="${line.replaceAll('"', "&quot;")}"`);
    expect(html).toMatch(/title/);
  }
  expect(renderToStaticMarkup(chatGlyph(chat({ status: "working" }), ["coder"]))).toContain('aria-label="coder working"');
  expect(renderToStaticMarkup(chatGlyph(chat()))).toContain("aria-hidden");
});

test("boardLineOf reads the live row's line and is undefined without one", () => {
  const live = [row("a", sum({ line: "Done · 1 debt" })), row("b"), row("c", sum({ line: "" }))];
  expect(boardLineOf(live, "a")).toBe("Done · 1 debt");
  expect(boardLineOf(live, "b")).toBeUndefined();
  expect(boardLineOf(live, "c")).toBeUndefined();
  expect(boardLineOf(live, "zzz")).toBeUndefined();
});

test("the panel lists Now, Tasks linked to the Tasks tab, Debt with its verify command, and the last card", () => {
  const b = board({
    now: [{ kind: "worker", who: "coder", task: "T-2 add tests", last: "Bash: bun test", elapsedMin: 12, expectedMin: 45, stalled: true, alert: "no output for 10 min" }],
    steps: [{ id: "T-2", text: "add tests", state: "doing", owner: "coder" }, { id: "T-3", text: "ship", state: "blocked", why: "waits on CI" }],
    debt: [{ kind: "unverified", text: "coder: tests claimed", ref: "r42" }],
    card: card({ state: "open", next: ["ship"], open: 1 }),
  });
  const html = renderToStaticMarkup(createElement(WorkBoard, { board: b, loading: false, error: null, onClose: () => {} }));
  expect(html).toContain("12 / 45 min");
  expect(html).toContain("stalled");
  expect(html).toContain("no output for 10 min");
  expect(html).toContain('href="#/workspace?view=tasks&amp;task=T-2"');
  expect(html).toContain("waits on CI");
  expect(html).toContain("verify show r42");
  expect(html).toContain("Still open: 1");
  expect(html).toContain("Tasks");
  expect(html).not.toContain("Checklist");
});

test("the panel says so when it is empty, loading or failed", () => {
  const html = (p: Parameters<typeof WorkBoard>[0]) => renderToStaticMarkup(createElement(WorkBoard, p));
  expect(html({ board: board(), loading: false, error: null, onClose: () => {} })).toContain("Nothing is running.");
  expect(html({ board: null, loading: true, error: null, onClose: () => {} })).toContain("Loading…");
  expect(html({ board: null, loading: false, error: "host down", onClose: () => {} })).toContain("Could not read the board: host down");
});

test("the overview route has its own breadcrumb under Managers, not a manager named work", () => {
  expect(crumbs("/managers/work")).toEqual([{ label: "Managers", path: "/managers" }, { label: "Work overview" }]);
});

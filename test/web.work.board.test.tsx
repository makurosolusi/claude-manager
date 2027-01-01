import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, BoardSummary, Card, VerifyFacts } from "../src/board/board.types.ts";
import { WorkBoard } from "../src/web/components/work.board.tsx";
import { cardLabel, WorkCard } from "../src/web/components/work.card.tsx";
import { debtLine, humanLine, verifyChips, verifyRequest } from "../src/web/components/work.card.debt.tsx";
import { stripTaskId } from "../src/web/lib/task.title.ts";
import { chatHint } from "../src/web/lib/workspace.sidebar.words.ts";
import { boardLineOf } from "../src/web/lib/board.line.ts";
import { cardIsStale, CARD_RETRY_MS, loadBoard, touchesBoard } from "../src/web/lib/board.client.ts";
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
  expect(rows[1]).toMatchObject({ name: "Unnamed manager", managerId: "d", board: null, href: null });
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

test("a work event rereads the board of the chats it names, or every open one when it names none", () => {
  expect([touchesBoard("m1", ["m2", "m1"]), touchesBoard("m1", []), touchesBoard("m1", ["m2"])]).toEqual([true, true, false]);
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

test("card colours and headlines: green Done, amber Done with N questions, neutral Still open: N", () => {
  expect(cardLabel("done", 0, 0)).toEqual({ title: "Done", tone: "success" });
  expect(cardLabel("done-debt", 2, 0)).toEqual({ title: "Done, 2 questions for you", tone: "warning" });
  expect(cardLabel("open", 0, 3)).toEqual({ title: "Still open: 3", tone: "neutral" });
  expect(cardLabel("open", 0, 0).title).toBe("Still open");
  const html = (c: Card) => renderToStaticMarkup(createElement(WorkCard, { card: c }));
  expect(html(card())).toContain("text-tone-success-fg");
  const debt = html(card({ state: "done-debt", debt: [{ kind: "unpushed", text: "2 commits not pushed" }], next: ["push"] }));
  expect(debt).toContain("Done, 1 question for you");
  // Amber is for unverified chips only, never the frame; git debt is muted info, not an owner action.
  expect(debt).not.toContain("tone-warning");
  expect(debt).toContain("Also open");
  expect(debt).not.toContain("Waiting for you");
  expect(debt).toContain("2 commits not pushed");
  expect(debt).toContain("push");
  const open = html(card({ state: "open", next: ["a"], open: 2 }));
  expect(open).toContain("Still open: 2");
  expect(open).toContain("text-tone-neutral-fg");
});

const facts: VerifyFacts = { who: "coder", model: "opus", risk: "high", reasons: ["data"], verified: 1, claims: 3, task: "T-7 Add login", issue: '"tests pass" has no trace in the worker\'s own run' };
/** The card's visible text, tags dropped: what the owner reads. */
const textOf = (markup: string) => markup.replace(/<[^>]*>/g, " ");

test("verify debt reads as a sentence plus chips with Verify now and Details, never raw text or ids", () => {
  const c = card({ state: "done-debt", done: [], debt: [{ kind: "unverified", text: "Unverified: coder report (opus)", ref: "r-a0ffe33c", verify: facts }, { kind: "question", text: "waits on you: Bash" }, { kind: "skipped", text: "2 skipped tests" }] });
  const markup = renderToStaticMarkup(createElement(WorkCard, { card: c, onAsk: () => {}, summary: "2 bots · 4m 12s" }));
  const text = textOf(markup);
  expect(text).toContain("Coder&#x27;s report on Add login has not been checked yet.");
  expect(text).toContain("Unverified: coder report (opus)");
  expect(text).toContain("high risk: data");
  expect(text).toContain("1 of 3 claims verified");
  expect(text).toContain("Verify now");
  expect(text).toContain("Details");
  expect(text).toContain("Waiting for you");
  expect(text).toContain("Bash");
  expect(text).toContain("2 bots · 4m 12s");
  for (const bad of ["[verify", "r-a0ffe33c", "key=", "T-7"]) expect(markup).not.toContain(bad);
  expect(text).not.toMatch(/\br-[0-9a-f]/);
  expect(markup.match(/text-tone-warning-fg/g)?.length).toBe(1);
  expect(verifyChips({ ...facts, claims: 0, reasons: [], risk: "low" }).map((x) => x.label)).toEqual(["Unverified: coder report (opus)", "low risk"]);
  const ask = verifyRequest(c.debt[0]!, c.at, T0 + 12 * 60_000);
  expect(ask).toBe("Please verify the coder report (opus) from 12m ago for Add login now.");
  expect(ask).not.toMatch(/r-[0-9a-f]|T-\d/);
});

test("an old saved card with raw verify text and Reply only shows plain words and the turn summary", () => {
  const raw = "unverified: [verify r-a0ffe33c · researcher/opus · track new · risk low · claims 0/0 verified · over cap · spot-check]";
  const markup = renderToStaticMarkup(createElement(WorkCard, { card: card({ state: "done-debt", done: ["Reply only"], debt: [{ kind: "unverified", text: raw, ref: "r-a0ffe33c" }] }), summary: "Answered directly · 12s" }));
  const text = textOf(markup);
  expect(text.split("Unverified helper report").length - 1).toBe(1);
  expect(text).toContain("Answered directly · 12s");
  expect(text).not.toContain("Reply only");
  for (const bad of ["[verify", "r-a0ffe33c", "claims 0/0", "risk low"]) expect(markup).not.toContain(bad);
  expect(humanLine("T-12 Add login")).toBe("Add login");
  // The raw-text fallback is for debt only: an old Done line with a report id keeps its words, the id goes.
  expect(humanLine("coder report r-a0ffe33c")).toBe("coder report");
  expect(debtLine("coder report r-a0ffe33c")).toBe("Unverified helper report");
  const done = textOf(renderToStaticMarkup(createElement(WorkCard, { card: card({ done: ["T-4 coder report r-a0ffe33c"], next: ["T-5 ship r-bbbbbbbb"] }) })));
  expect(done).toContain("coder report");
  expect(done).toContain("ship");
  expect(done).not.toMatch(/Unverified|r-[0-9a-f]|T-\d/);
  expect(stripTaskId("T-3")).toBe("T-3");
  expect(stripTaskId("T-3: Run the tests")).toBe("Run the tests");
});

test("Next shows at most 3 tasks plus Show more (N) to the Tasks tab", () => {
  const html = (c: Card) => renderToStaticMarkup(createElement(WorkCard, { card: c }));
  const many = html(card({ state: "open", open: 5, next: ["T-1 one", "two", "three"], nextMore: 4 }));
  expect(many.match(/<li>/g)?.length).toBe(3);
  expect(many).toContain("Show more (4)");
  expect(many).toContain('href="#/workspace?view=tasks"');
  expect(textOf(many)).not.toContain("T-1");
  // An old card that saved more than 3 still shows 3 and counts the rest.
  const old = html(card({ state: "open", next: ["a", "b", "c", "d", "e"] }));
  expect(old.match(/<li>/g)?.length).toBe(3);
  expect(old).toContain("Show more (2)");
  expect(html(card({ state: "open", next: ["a"] }))).not.toContain("Show more");
});

test("hovering a chat in the sidebar tells the board line, who runs it, the model and its workers", () => {
  const line = 'coder: running "bun test" 12/45m · 3/8 · 2 debt';
  const chat = { id: "m1", sessionId: "m1", title: "Fix login", call: "kambing", model: "claude-opus-5-5", at: null, unread: false, pinned: false } as ChatLine;
  expect(chatHint(chat, { by: "Run by Max · Default", workers: ["coder", "tester"], board: line }).split("\n")).toEqual(["Fix login", "kambing · Run by Max · Default", "Opus 5.5", "coder, tester working", line]);
  expect(chatHint({ ...chat, call: undefined, model: undefined }, { workers: [] })).toBe("Fix login");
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
  expect(html).not.toContain("verify show");
  expect(html).not.toContain("r42");
  expect(html).toContain("Still open: 1");
  expect(html).toContain("Tasks");
  expect(html).not.toContain("Checklist");
});

test("the board's Debt list reads each cleanup item as a labelled sentence", () => {
  const debt: Board["debt"] = [{ kind: "unreleased", text: "177 unreleased changes" }, { kind: "unpushed", text: "2 commits on fix/x" }, { kind: "skipped", text: "2 skipped tests" }, { kind: "todo", text: "3 in src/a.ts" }, { kind: "question", text: "waits on you: Bash" }];
  const html = renderToStaticMarkup(createElement(WorkBoard, { board: board({ debt }), loading: false, error: null, onClose: () => {} }));
  for (const line of ["Not in a release yet: 177 unreleased changes", "Not pushed: 2 commits on fix/x", "Tests skipped: 2 skipped tests", "TODO notes added: 3 in src/a.ts", "Waiting for you: Bash"]) expect(html).toContain(line);
  for (const old of ["Not released", "TODO left", "Skipped checks", "Waits on you"]) expect(html).not.toContain(old);
});

test("the panel says so when it is empty, loading or failed", () => {
  const html = (p: Parameters<typeof WorkBoard>[0]) => renderToStaticMarkup(createElement(WorkBoard, p));
  expect(html({ board: board(), loading: false, error: null, onClose: () => {} })).toContain("Nothing is running.");
  expect(html({ board: null, loading: true, error: null, onClose: () => {} })).toContain("Loading…");
  expect(html({ board: null, loading: false, error: "host down", onClose: () => {} })).toContain("Could not read the board: host down");
});

test("the Tasks heading counts the team's queue like the card's header, never his requests themselves", () => {
  const own = { id: "T-1", text: "Make the login", state: "next", from: { kind: "own" } } as const;
  const piece = { id: "T-2", text: "Add the form", state: "next", from: { kind: "request", id: 1, title: "Make the login" } } as const;
  const view = (steps: Board["steps"]) => renderToStaticMarkup(createElement(WorkBoard, { board: board({ steps }), loading: false, error: null, onClose: () => {} }));
  const counted = /aria-label="Tasks"[^>]*><h3[^>]*><svg(?:(?!<\/h3>).)*<span>Tasks<span[^>]*>(\d+)</;
  expect(counted.exec(view([own, piece]))?.[1]).toBe("1");
  const onlyOwn = view([own]);
  expect(onlyOwn).not.toMatch(counted);
  expect(onlyOwn).toContain("No tasks right now. Your requests are in My requests.");
});

test("the overview route is a page of its own, not a manager named work", () => {
  expect(crumbs("/managers/work")).toEqual([{ label: "Work overview" }]);
});

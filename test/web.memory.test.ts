import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { emptySections, type BrainHistoryLine, type BrainListRow, type BrainSections, type BrainView } from "../src/brain/brain.types.ts";
import { MemoryListControls } from "../src/web/components/memory.list.tsx";
import { MemorySearchHits } from "../src/web/components/memory.search.tsx";
import { NoteCard } from "../src/web/components/memory.note.tsx";
import { deleteWorktree, undoMerge } from "../src/web/lib/memory.actions.ts";
import { chooseLast, nextPick } from "../src/web/lib/last.opened.ts";
import { breakdown, highlight, lineThatRemoved, memoryHref, openOrder, splitWhy, visibleRows } from "../src/web/lib/memory.model.ts";

// test-only fixtures
const counts = (over: Partial<BrainListRow["counts"]> = {}) => ({ ...(Object.fromEntries(Object.keys(emptySections()).map((s) => [s, 0])) as BrainListRow["counts"]), ...over });
const row = (key: string, name: string, updatedAt: string, over: Partial<BrainListRow> = {}): BrainListRow => ({ key, name, path: `/w/${name}`, updatedAt, counts: counts({ tasks: 1 }), ...over });
const ROWS = [
  row("-w-b", "beta", "2026-12-03T00:00:00Z", { counts: counts({ tasks: 5, decisions: 2 }) }),
  row("-w-a", "alpha", "2026-12-04T00:00:00Z"),
  row("-w-e", "empty", "2026-12-05T00:00:00Z", { counts: counts() }),
  row("-w-g", "gone", "2026-12-01T00:00:00Z", { missing: true }),
  row("-w-p", "parent", "2026-11-01T00:00:00Z", { counts: counts(), worktrees: [row("-w-p--claude-worktrees-x", "x", "2026-11-02T00:00:00Z")] }),
];

describe("memory model", () => {
  test("sorts by recent, name and most notes; hides empty and missing projects but keeps worktree-only parents", () => {
    const keys = (sort: "recent" | "name" | "notes", hideEmpty = false, q = "") => visibleRows(ROWS, { q, sort, hideEmpty }).map((r) => r.name);
    expect(keys("recent")).toEqual(["empty", "alpha", "beta", "gone", "parent"]);
    expect(keys("name")).toEqual(["alpha", "beta", "empty", "gone", "parent"]);
    expect(keys("notes")[0]).toBe("beta");
    expect(keys("recent", true)).toEqual(["alpha", "beta", "parent"]);
    expect(keys("recent", false, "ALP")).toEqual(["alpha"]);
    expect(keys("recent", false, "/w/gone")).toEqual(["gone"]);
  });
  test("opens by itself the project worked in last; a remembered pick still holds, and only empty projects fall back to Global", () => {
    const order = openOrder(ROWS);
    expect(chooseLast(order, null)).toBe("-w-a"); // the newest with notes, not the newer empty one
    expect(chooseLast(order, "-w-b")).toBe("-w-b");
    expect(chooseLast(order, "-w-p--claude-worktrees-x")).toBe("-w-p--claude-worktrees-x");
    expect(chooseLast(openOrder([ROWS[2]!]), null)).toBe("_global");
    expect(openOrder([])).toEqual([]);
    expect(nextPick("-w-g", "-w-a", order, "-w-b", [])).toBe("-w-g"); // the address wins
  });
  test("breakdown names the biggest sections first", () => {
    expect(breakdown({ counts: counts({ tasks: 5, decisions: 2, risks: 1, goal: 1 }) })).toBe("5 tasks · 2 decisions · 1 goal");
    expect(breakdown({ counts: counts() })).toBe("");
  });
  test("a decision's why is split off; text without one is kept whole", () => {
    expect(splitWhy("Use Bun: why it is fast: why not")).toEqual({ text: "Use Bun: why it is fast", why: "not" });
    expect(splitWhy("Use Bun")).toEqual({ text: "Use Bun" });
  });
  test("highlight marks every query word, case ignored, and escapes regex characters", () => {
    expect(highlight("Fix Login (soon)", "login soon")).toEqual([{ text: "Fix ", hit: false }, { text: "Login", hit: true }, { text: " (", hit: false }, { text: "soon", hit: true }, { text: ")", hit: false }]);
    expect(highlight("a+b", "+")).toEqual([{ text: "a+b", hit: false }]);
  });
  test("deep links carry the project, section and note", () => {
    expect(memoryHref("-w-a", { s: "tasks", n: "b3" })).toBe("#/memory/-w-a?s=tasks&n=b3");
    expect(memoryHref()).toBe("#/memory");
  });
  test("the line that removed or finished a note is found for its Undo", () => {
    const lines: BrainHistoryLine[] = [
      { ts: "t3", source: "owner", ops: [{ op: "pin", id: "b1", pinned: true }], inverse: [{ op: "pin", id: "b1", pinned: false }] },
      { ts: "t2", source: "owner", ops: [{ op: "done", id: "b1" }], inverse: [{ op: "remove", id: "b1" }] },
      { ts: "t1", source: "owner", ops: [{ op: "remove", id: "b2" }] },
    ];
    expect(lineThatRemoved(lines, "b1")?.ts).toBe("t2");
    expect(lineThatRemoved(lines, "b2")).toBeUndefined(); // nothing to undo with
  });
});

describe("memory views", () => {
  const noop = () => {};
  const card = (section: "tasks" | "decisions", text: string, readOnly = false) => renderToStaticMarkup(createElement(NoteCard, {
    item: { id: "b4", text, src: "update", at: "2026-12-01T00:00:00Z" }, section, readOnly, focused: false, q: "cache",
    act: { save: async () => null, remove: noop, pin: noop, done: noop },
  }));
  test("a task has a done checkbox; a decision shows its why; the author is named; hits are marked", () => {
    expect(card("tasks", "Warm the cache")).toContain('aria-label="Mark done: Warm the cache"');
    const d = card("decisions", "Drop the cache: why <it> is stale");
    expect(d).toContain("Why: ");
    expect(d).toContain("&lt;it&gt; is stale");
    expect(d).toContain("Manager");
    expect(d).toContain("<mark");
    expect(card("tasks", "x", true)).not.toContain("Delete note");
  });
  test("the list says how many projects the toggle hides, with a Show button", () => {
    const c = (hideEmpty: boolean) => ({ q: "", setQ: noop, sort: "recent" as const, setSort: noop, hideEmpty, setHideEmpty: noop });
    const html = renderToStaticMarkup(createElement(MemoryListControls, { c: c(true), hidden: 3 }));
    expect(html).toContain("3 hidden (empty or folder missing) ·");
    expect(html).toContain(">Show</button>");
    expect(renderToStaticMarkup(createElement(MemoryListControls, { c: c(false), hidden: 3 }))).not.toContain("hidden (");
  });
  test("search hits link to their note and name their project", () => {
    const html = renderToStaticMarkup(createElement(MemorySearchHits, { q: "login", error: null, rows: ROWS, hits: [{ key: "-w-a", id: "b1", text: "Login flow", section: "tasks" }] }));
    expect(html).toContain('href="#/memory/-w-a?s=tasks&amp;n=b1"');
    expect(html).toContain("alpha · Open tasks");
    expect(renderToStaticMarkup(createElement(MemorySearchHits, { q: "zz", error: null, rows: ROWS, hits: [] }))).toContain("No note mentions");
  });
});

describe("worktree delete and merge undo", () => {
  const at = "2026-12-01T00:00:00Z";
  const meta = { version: 1 as const, offsets: {}, costWeek: { weekStart: "2026-11-30", usd: 0 } };
  test("delete answers the ts of its own history line, not the newest one", async () => {
    const sections: BrainSections = { ...emptySections(), tasks: [{ id: "b1", text: "A", src: "update", at }], risks: [{ id: "b2", text: "B", src: "update", at }] };
    const view: BrainView = { key: "wt", seq: 2, etag: "e1", updatedAt: at, meta, sections };
    const puts: string[] = [];
    const history: BrainHistoryLine[] = [
      { ts: "t-newer", source: "brain-update", ops: [{ op: "add", section: "goal", text: "x" }], inverse: [{ op: "remove", id: "b3" }] }, // someone wrote after
      { ts: "t-delete", source: "owner", ops: [{ op: "remove", id: "b1" }, { op: "remove", id: "b2" }], inverse: [] },
    ];
    const api = { get: async () => view, put: async (k: string, _s: BrainSections, e: string) => { puts.push(`${k}:${e}`); return view; }, history: async () => ({ items: history }) };
    expect(await deleteWorktree(api, "wt")).toBe("t-delete");
    expect(puts).toEqual(["wt:e1"]);
    await expect(deleteWorktree({ ...api, history: async () => ({ items: [history[0]!] }) }, "wt")).rejects.toThrow(/no history line/);
    puts.length = 0;
    const empty = { ...api, get: async () => ({ ...view, sections: emptySections() }) };
    expect(await deleteWorktree(empty, "wt")).toBeNull(); // nothing to delete: no write, no Undo
    expect(puts).toEqual([]);
  });
  test("undoing a merge undoes both sides by their own ts", async () => {
    const calls: string[] = [];
    const api = { undo: async (k: string, ts: string) => { calls.push(`${k}@${ts}`); } };
    await undoMerge(api, "parent", "wt", { key: "tp", from: "tw" });
    expect(calls).toEqual(["wt@tw", "parent@tp"]);
    await undoMerge(api, "parent", "wt", { key: null, from: "tw2" });
    expect(calls.at(-1)).toBe("wt@tw2");
  });
});

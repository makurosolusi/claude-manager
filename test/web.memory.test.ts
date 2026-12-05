import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { emptySections, type BrainHistoryLine, type BrainListRow, type BrainSections, type BrainView } from "../src/brain/brain.types.ts";
import { MemorySearchHits } from "../src/web/components/memory.search.tsx";
import { NoteCard } from "../src/web/components/memory.note.tsx";
import { mergeWorktree } from "../src/web/lib/memory.actions.ts";
import { breakdown, highlight, lineThatRemoved, memoryHref, splitWhy, visibleRows } from "../src/web/lib/memory.model.ts";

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
  test("search hits link to their note and name their project", () => {
    const html = renderToStaticMarkup(createElement(MemorySearchHits, { q: "login", error: null, rows: ROWS, hits: [{ key: "-w-a", id: "b1", text: "Login flow", section: "tasks" }] }));
    expect(html).toContain('href="#/memory/-w-a?s=tasks&amp;n=b1"');
    expect(html).toContain("alpha · Open tasks");
    expect(renderToStaticMarkup(createElement(MemorySearchHits, { q: "zz", error: null, rows: ROWS, hits: [] }))).toContain("No note mentions");
  });
});

describe("mergeWorktree", () => {
  test("adds the worktree's notes to the project, then empties the worktree brain", async () => {
    const sections = (over: Partial<BrainSections>): BrainSections => ({ ...emptySections(), ...over });
    const at = "2026-12-01T00:00:00Z";
    const views: Record<string, BrainView> = {
      parent: { key: "parent", seq: 1, etag: "e-p", updatedAt: at, meta: { version: 1, offsets: {}, costWeek: { weekStart: "2026-11-30", usd: 0 } }, sections: sections({ tasks: [{ id: "b1", text: "Keep", src: "owner", at }] }) },
      wt: { key: "wt", seq: 2, etag: "e-w", updatedAt: at, meta: { version: 1, offsets: {}, costWeek: { weekStart: "2026-11-30", usd: 0 } }, sections: sections({ tasks: [{ id: "b1", text: "From worker", src: "update", at }], risks: [{ id: "b2", text: "Flaky test", src: "update", at }] }) },
    };
    const puts: [string, BrainSections, string][] = [];
    const n = await mergeWorktree({ get: async (k) => views[k]!, put: async (k, s, e) => { puts.push([k, s, e]); return views[k]!; } }, "parent", "wt");
    expect(n).toBe(2);
    expect(puts.map(([k, , e]) => [k, e])).toEqual([["parent", "e-p"], ["wt", "e-w"]]);
    expect(puts[0]![1].tasks).toEqual([expect.objectContaining({ id: "b1", text: "Keep" }), { text: "From worker" }] as never);
    expect(puts[0]![1].risks).toEqual([{ text: "Flaky test" }] as never);
    expect(Object.values(puts[1]![1]).flat()).toEqual([]);
  });
});

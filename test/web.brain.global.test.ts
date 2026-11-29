import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MemoryItem } from "../src/brain/brain.memory.types.ts";
import { GlobalNotesView } from "../src/web/components/brain.global.tsx";
import { BrainTabs } from "../src/web/components/brain.tabs.tsx";
import { budgetLine, GLOBAL_EMPTY_TEXT, sourceText } from "../src/web/lib/brain.global.model.ts";
import type { GlobalNotesState } from "../src/web/lib/brain.global.use.ts";

// test-only fixtures
const note = (id: string, text: string, over: Partial<MemoryItem> = {}): MemoryItem => ({
  id, text, scope: "global", pinned: false, createdAt: "2026-11-29T10:00:00.000Z", source: { by: "owner" }, uses: 0, ...over,
});
const noop = () => {};
const BUDGET = { global: { used: 620, max: 1000, archived: 0 }, project: { used: 1400, max: 1600, archived: 2 } };
const state = (over: Partial<GlobalNotesState> = {}): GlobalNotesState => ({
  view: { items: [], candidates: [], etag: "e" }, error: null, notice: null, closeNotice: noop,
  add: async () => null, edit: async () => null, remove: noop, pin: noop, move: noop, decide: noop, undo: noop, ...over,
});
const render = (s: GlobalNotesState, readOnly = false, brainKey: string | null = "proj-a") => renderToStaticMarkup(createElement(GlobalNotesView, { s, readOnly, brainKey }));

describe("Global tab", () => {
  test("tabs: Global | This project with the open one selected", () => {
    const html = renderToStaticMarkup(createElement(BrainTabs, { tab: "global", onTab: noop, children: "panel" }));
    expect(html).toMatch(/aria-selected="true"[^>]*>Global</);
    expect(html).toMatch(/aria-selected="false"[^>]*>This project</);
    expect(html).toContain("min-h-11");
  });

  test("empty state, add button, and no controls when read-only", () => {
    expect(render(state())).toContain(GLOBAL_EMPTY_TEXT);
    expect(render(state())).toContain("Add note");
    expect(render(state(), true)).not.toContain("Add note");
  });

  test("notes show who wrote them, pin, move and remove; the budget line reads plainly", () => {
    const items = [note("g1", "Reply in plain words", { pinned: true }), note("g2", "Ask first", { source: { by: "manager:abcdef1234567", project: "-Users-me-acme" } })];
    const html = render(state({ view: { items, candidates: [], etag: "e", budget: BUDGET } }));
    expect(html).toContain("Global 620/1000 · Project 1400/1600 · 2 in the archive");
    expect(html).toContain("Unpin note");
    expect(html).toContain("Manager abcdef12");
    expect(html).toContain("Move to this project only");
    expect(render(state({ view: { items, candidates: [], etag: "e" } }), false, null)).not.toContain("Move to this project only");
    expect(budgetLine({ ...BUDGET, project: { ...BUDGET.project, archived: 0 } })).toBe("Global 620/1000 · Project 1400/1600");
    expect(sourceText(note("g3", "x", { source: { by: "summarizer" } }))).toBe("Summarizer");
  });

  test("Saved · Undo shows Undo only when the write can be undone", () => {
    expect(render(state({ notice: { text: "Saved", undo: async () => {} } }))).toMatch(/Saved.*Undo/);
    expect(render(state({ notice: { text: "Dismissed" } }))).not.toContain("Undo");
  });

  test("suggestions show as Suggested for all projects with Promote and Dismiss", () => {
    const candidates = [note("g7", "Prefer small pull requests", { source: { by: "summarizer", project: "proj-a" } })];
    const html = render(state({ view: { items: [], candidates, etag: "e" } }));
    expect(html).toContain("Suggested for all projects");
    expect(html).toContain("Prefer small pull requests");
    expect(html).toContain("Promote");
    expect(html).toContain("Dismiss");
    expect(render(state({ view: { items: [], candidates, etag: "e" } }), true)).not.toContain("Promote");
  });
});

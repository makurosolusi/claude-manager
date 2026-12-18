import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MemoryItem } from "../src/brain/brain.memory.types.ts";
import { GlobalNotesView } from "../src/web/components/brain.global.tsx";
import { BrainTabs } from "../src/web/components/brain.tabs.tsx";
import { approverText, budgetLine, conflictsText, GLOBAL_EMPTY_TEXT, isUnverified, sourceText } from "../src/web/lib/brain.global.model.ts";
import type { GlobalNotesState } from "../src/web/lib/brain.global.use.ts";

// test-only fixtures
const note = (id: string, text: string, over: Partial<MemoryItem> = {}): MemoryItem => ({
  id, text, scope: "global", pinned: false, createdAt: "2026-11-29T10:00:00.000Z", source: { by: "owner" }, uses: 0, ...over,
});
const noop = () => {};
const BUDGET = { global: { used: 620, max: 1000, archived: 0 }, project: { used: 1400, max: 1600, archived: 2 } };
const state = (over: Partial<GlobalNotesState> = {}): GlobalNotesState => ({
  view: { items: [], candidates: [], etag: "e" }, error: null, notice: null, closeNotice: noop,
  add: async () => null, edit: async () => null, remove: noop, pin: noop, move: noop, decide: noop, confirm: noop, undo: noop, ...over,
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

  test("every note shows its approver; a legacy note says unverified and offers Confirm (not when read-only)", () => {
    const items = [
      note("g1", "Reply in plain words", { approval: { by: "owner", at: "2026-11-30T09:00:00.000Z", via: "telegram" } }),
      note("g2", "Old rule", { source: { by: "manager:abcdef1234567" }, approval: { by: "legacy", at: "2026-01-01T00:00:00.000Z", via: "migration" } }),
    ];
    const html = render(state({ view: { items, candidates: [], etag: "e" } }));
    expect(html).toContain("Approved by you on 2026-11-30 via Telegram");
    // The approver line sits below the list divider: it needs its own top padding and no negative margin pulling it onto the line.
    const approver = html.match(/<li data-approver="" class="([^"]*)"/)?.[1] ?? "";
    expect(approver).toContain("py-1.5");
    expect(approver).not.toContain("-mt-");
    expect(html).toContain("Unverified: not confirmed by you");
    expect(html.match(/>Confirm</g)).toHaveLength(1);
    expect(render(state({ view: { items, candidates: [], etag: "e" } }), true)).not.toContain(">Confirm<");
    expect(approverText(items[0]!)).toBe("Approved by you on 2026-11-30 via Telegram");
    expect(isUnverified(items[1]!)).toBe(true);
  });

  test("a candidate shows its evidence, what it replaces and what it may conflict with", () => {
    const old = note("g1", "Run the dev server on port 3000", { approval: { by: "owner", at: "2026-11-30T09:00:00.000Z", via: "dashboard" } });
    const rival = note("g2", "Run the dev server on port 4000", { approval: { by: "owner", at: "2026-11-30T09:00:00.000Z", via: "cli" } });
    const c = note("g7", "Run the dev server on port 5000", { source: { by: "manager:abcdef1234567" }, evidence: "owner asked on 2026-12-01", replaces: "g1", conflicts: ["g2"] });
    const html = render(state({ view: { items: [old, rival], candidates: [c], etag: "e" } }));
    expect(html).toContain("Evidence: owner asked on 2026-12-01");
    expect(html).toContain("Would replace g1 &quot;Run the dev server on port 3000&quot;");
    expect(html).toContain("May conflict with g2 &quot;Run the dev server on port 4000&quot;");
    expect(html).toContain("Promote");
    expect(conflictsText(note("g8", "x"), [])).toBeNull();
  });

  test("a note from the owner's words says so and where, with what it replaced and may conflict with; no Confirm", () => {
    const rival = note("g2", "Run the dev server on port 3000", { approval: { by: "owner", at: "2026-11-30T09:00:00.000Z", via: "cli" } });
    const n = note("g5", "Run the dev server on port 4000", { source: { by: "manager:abcdef1234567" }, replaces: "g1", conflicts: ["g2"], approval: { by: "owner", at: "2026-12-01T00:00:00.000Z", via: "owner-words", source: "inbox#30" } });
    expect(approverText(n)).toBe("From your words · inbox#30");
    const html = render(state({ view: { items: [rival, n], candidates: [], etag: "e" } }));
    expect(html).toContain("From your words · inbox#30");
    expect(html).toContain("Replaced g1");
    expect(html).toContain("May conflict with g2 &quot;Run the dev server on port 3000&quot;");
    expect(html).not.toContain(">Confirm<");
  });

  test("the weekly digest lists the suggestions that expired this week and counts the waiting ones; none when both are empty", () => {
    const now = Date.now();
    const gone = note("g9", "Prefer tabs", { source: { by: "manager:abcdef1234567" }, expiredAt: new Date(now - 86_400_000).toISOString() });
    const old = note("g8", "Prefer spaces", { expiredAt: new Date(now - 30 * 86_400_000).toISOString() });
    const html = render(state({ view: { items: [], candidates: [note("g7", "Keep it short")], expired: [old, gone], etag: "e" } }));
    expect(html).toContain("This week&#x27;s digest");
    expect(html).toContain("1 expired undecided, 1 waiting. None of them blocks work.");
    expect(html).toContain("Prefer tabs");
    expect(html).not.toContain("Prefer spaces");
    expect(render(state({ view: { items: [], candidates: [], expired: [old], etag: "e" } }))).not.toContain("digest");
  });
});

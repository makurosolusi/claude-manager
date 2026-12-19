import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NoteMeta } from "../src/notes/notes.types.ts";
import { NOTES_SHOWN, NotesView, notesMeta } from "../src/web/components/workspace.dock.notes.tsx";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";

// test-only fixtures
const NOW = Date.parse("2026-12-19T10:00:00.000Z");
const note = (id: string, over: Partial<NoteMeta> = {}): NoteMeta => ({
  id, project: "_global", path: `${id}.md`, title: `Note ${id}`, tags: [], pinned: false, template: "none",
  created: "2026-12-18T10:00:00.000Z", updated: "2026-12-18T10:00:00.000Z", createdBy: "owner", ...over,
});
const view = (items: NoteMeta[]) => renderToStaticMarkup(createElement(NotesView, { items, now: NOW, onOpen: () => {} }));
/** Visible text only. */
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("the Notes widget", () => {
  test("joins the registry after Images, titled Notes", () => {
    expect(DOCK_CARD_IDS.indexOf("notes")).toBe(DOCK_CARD_IDS.indexOf("files") + 1);
    expect(DOCK_CARD_TITLES.notes).toBe("Notes");
  });
  test("the header counts the notes and the new ones, and leaves a zero part out", () => {
    expect(notesMeta(12, 2)).toBe("12 notes · 2 new");
    expect(notesMeta(1, 0)).toBe("1 note");
    expect(notesMeta(0, 0)).toBe("");
  });
  test("no notes says how to start one", () => {
    expect(text(view([]))).toContain("No notes yet. Start one with New note.");
  });
  test("pinned first, then newest; each row says who wrote it and when", () => {
    const out = view([
      note("n1", { updated: "2026-12-19T09:55:00.000Z" }),
      note("n2", { pinned: true, updated: "2026-12-10T10:00:00.000Z" }),
      note("n3", { updated: "2026-12-19T08:00:00.000Z", createdBy: undefined }),
    ]);
    expect(out.indexOf("Note n2")).toBeLessThan(out.indexOf("Note n1"));
    expect(out.indexOf("Note n1")).toBeLessThan(out.indexOf("Note n3"));
    expect(out).toContain('aria-label="Pinned"');
    expect(text(out)).toContain("You");
    expect(text(out)).toContain("Unknown");
  });
  test("a 200-character title wraps to 2 lines with the full title on hover; only the first few show", () => {
    const long = `${"Plan for the overview widgets and more ".repeat(6).slice(0, 199)}.`;
    const items = [note("n0", { title: long, pinned: true }), ...[1, 2, 3, 4, 5, 6].map((n) => note(`n${n}`))];
    const out = view(items);
    expect(out).toContain(`title="${long}"`);
    expect(out).toMatch(/class="line-clamp-2 min-w-0[^"]*" title=/);
    expect(out).toContain("max-sm:min-h-11");
    expect(out.match(/<li /g)?.length).toBe(NOTES_SHOWN);
  });
});

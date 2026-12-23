import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NoteMeta } from "../src/notes/notes.types.ts";
import { managerNotes, noteNews, NOTES_SHOWN, NotesView, notesMeta } from "../src/web/components/workspace.dock.notes.tsx";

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
  test("is news only when a manager wrote here in the last day: this project, or this chat's own manager", () => {
    const by = (id: string, over: Partial<NoteMeta>) => note(id, { created: "2026-12-19T09:50:00.000Z", createdBy: "manager:other", project: "-Users-me-shop", ...over });
    const news = managerNotes([
      by("mine", {}), by("own", { project: "_global", createdBy: "manager:c1", created: "2026-12-19T09:55:00.000Z" }), by("elsewhere", { project: "-Users-me-blog" }),
      by("old", { created: "2026-12-17T09:50:00.000Z" }), by("owner", { createdBy: "owner" }), by("worker", { createdBy: "worker:coder@c1" }),
    ], { chat: "c1", root: "/Users/me/shop", now: NOW });
    expect(news.map((n) => n.id)).toEqual(["own", "mine"]);
    const nameOf = () => "robin";
    expect(noteNews(news.slice(1), nameOf, NOW)).toBe("robin wrote a note 10 min ago");
    expect(noteNews(news, nameOf, NOW)).toBe("2 new notes, the last by robin 5 min ago");
    expect(noteNews([], nameOf, NOW)).toBe("");
  });
  test("the header counts the notes and the new ones, and leaves a zero part out", () => {
    expect(notesMeta(12, 2)).toBe("12 notes · 2 new");
    expect(notesMeta(1, 0)).toBe("1 note");
    expect(notesMeta(0, 0)).toBe("");
  });
  test("no notes: an empty state that says what goes here, with New note", () => {
    const out = renderToStaticMarkup(createElement(NotesView, { items: [], now: NOW, onOpen: () => {}, onNew: () => {} }));
    expect(out).toContain('aria-label="No notes yet"');
    expect(out).toMatch(/<button[^>]*>New note<\/button>/);
  });
  test("pinned first, then newest; each row says who wrote it (when known) and when, once", () => {
    const out = view([
      note("n1", { updated: "2026-12-19T09:55:00.000Z" }),
      note("n2", { pinned: true, updated: "2026-12-10T10:00:00.000Z" }),
      note("n3", { updated: "2026-12-19T08:00:00.000Z", createdBy: undefined }),
    ]);
    expect(out.indexOf("Note n2")).toBeLessThan(out.indexOf("Note n1"));
    expect(out.indexOf("Note n1")).toBeLessThan(out.indexOf("Note n3"));
    expect(out).toContain('aria-label="Pinned"');
    expect(text(out)).toContain("You");
    expect(text(out)).not.toContain("Unknown");
    expect(out.match(/<time /g)).toHaveLength(3);
    expect(out).toMatch(/title="Updated [^"]*&#10;Created [^"]*"|title="Updated [^"]*\nCreated [^"]*"/);
  });
  test("a row shows what the note is, and a recording its length or that it is running", () => {
    const out = view([note("n1", { kind: "recording", recording: { seconds: 724, state: "ready" } }), note("n2", { kind: "voice" }), note("n3"), note("n4", { recording: { seconds: 3, state: "recording" } })]);
    expect(out.match(/aria-label="Recording"/g)).toHaveLength(2);
    expect(out).toContain('aria-label="Voice note"');
    expect(out).toContain('aria-label="Text note"');
    expect(text(out)).toContain("12:04");
    expect(text(out)).toContain("Recording now");
  });
  test("an untitled note is named by its first line and previews the rest", () => {
    const out = text(view([note("n1", { title: "Untitled note", excerpt: "# Call the bank\nask about the **fee**" })]));
    expect(out).toContain("Call the bank");
    expect(out).toContain("ask about the fee");
    expect(out).not.toContain("Untitled");
  });
  test("a 200-character title wraps to 2 lines with the full title on hover; only the first few show", () => {
    const long = `${"Plan for the overview widgets and more ".repeat(6).slice(0, 199)}.`;
    const items = [note("n0", { title: long, pinned: true }), ...[1, 2, 3, 4, 5, 6].map((n) => note(`n${n}`))];
    const out = view(items);
    expect(out).toContain(`title="${long}"`);
    expect(out).toMatch(/class="line-clamp-2 min-w-0[^"]*" title=/);
    expect(out).toContain("max-sm:min-h-11");
    expect(out.match(/<li /g)?.length).toBe(NOTES_SHOWN);
    expect(NOTES_SHOWN).toBe(5);
    expect(text(out)).toContain(`Show more (${items.length - NOTES_SHOWN} left)`);
    expect(out).toMatch(/<a href="#\/notes"[^>]*>See all<\/a>/);
  });
});

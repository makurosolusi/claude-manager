import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NoteMeta } from "../src/notes/notes.types.ts";
import { NoteAuthorFilter, NoteAuthorLine, editedByOther } from "../src/web/components/notes.author.tsx";
import { NotesList } from "../src/web/components/notes.list.tsx";
import { authorFilterOf } from "../src/web/pages/notes.page.tsx";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const meta = (o: Partial<NoteMeta>): NoteMeta => ({ id: "id000001", project: "_global", path: "x.md", title: "T", tags: [], pinned: false, template: "none", created: "2026-12-10T08:00:00Z", updated: "2026-12-18T11:00:00Z", ...o });
const noop = () => undefined;
const listProps = { total: 2, loading: false, error: null, selectedId: null, query: "", tag: null, now: NOW, onQuery: noop, onTag: noop, onOpen: noop, empty: "None." };

describe("note authors on the page", () => {
  test("each row shows its writer, no chip for an old note, and who edited it last when that is someone else", () => {
    const out = renderToStaticMarkup(createElement(NotesList, { ...listProps, items: [
      meta({ id: "id000001", title: "Mine", createdBy: "owner", updatedBy: "manager:abcdef123456" }),
      meta({ id: "id000002", title: "Old" }),
    ] }));
    expect(out).toContain("Written by You");
    expect(out).toContain("edited by manager abcdef12");
    expect(out).not.toContain("Unknown");
    expect(out.match(/Written by /g)).toHaveLength(1);
  });
  test("the header says edited by X and when, only when the last editor differs", () => {
    const other = renderToStaticMarkup(createElement(NoteAuthorLine, { note: { createdBy: "device:0a1b Phone", updatedBy: "worker:coder@abcdef123456", updated: "2026-12-18T11:55:00Z" }, now: NOW }));
    expect(other).toContain("Phone (device)");
    expect(other).toContain("edited by coder of manager abcdef12, 5 min ago");
    expect(renderToStaticMarkup(createElement(NoteAuthorLine, { note: { createdBy: "owner", updatedBy: "owner", updated: "2026-12-18T11:55:00Z" }, now: NOW }))).not.toContain("edited by");
    expect(editedByOther({ createdBy: undefined, updatedBy: "owner" })).toBe(true);
    expect(editedByOther({ createdBy: "owner", updatedBy: undefined })).toBe(false);
  });
  test("quick filters and the author picker show the chosen ones; the URL keeps them", () => {
    const out = renderToStaticMarkup(createElement(NoteAuthorFilter, { by: "managers", author: "manager:abc", authors: ["owner", "manager:abc"], onBy: noop, onAuthor: noop }));
    for (const label of ["All", "By me", "By managers", "By workers"]) expect(out).toContain(`>${label}</button>`);
    expect(out).toMatch(/aria-pressed="true"[^>]*>By managers</);
    expect(out.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(out).toContain('aria-label="Written by"');
    expect(out).toContain('<option value="manager:abc" selected="">');
    expect(authorFilterOf(new URLSearchParams("by=workers&author=owner"))).toEqual({ by: "workers", author: "owner" });
    expect(authorFilterOf(new URLSearchParams("by=robots"))).toEqual({ by: null, author: null });
  });
  test("the list shows the author filters only where the page asks for them", () => {
    expect(renderToStaticMarkup(createElement(NotesList, { ...listProps, items: [] }))).not.toContain("By managers");
    expect(renderToStaticMarkup(createElement(NotesList, { ...listProps, items: [], by: null, onBy: noop }))).toContain("By managers");
  });
});

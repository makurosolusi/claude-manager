import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NoteMeta } from "../src/notes/notes.types.ts";
import { NoteAuthorLine, NoteAuthorOptions, editedByOther } from "../src/web/components/notes.author.tsx";
import { NotesList } from "../src/web/components/notes.list.tsx";
import { NO_FILTER } from "../src/web/lib/notes.view.ts";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const meta = (o: Partial<NoteMeta>): NoteMeta => ({ id: "id000001", project: "_global", path: "x.md", title: "T", tags: [], pinned: false, template: "none", created: "2026-12-10T08:00:00Z", updated: "2026-12-18T11:00:00Z", ...o });
const noop = () => undefined;
const listProps = { total: 2, loading: false, error: null, selectedId: null, filter: NO_FILTER, onFilter: noop, now: NOW, onOpen: noop };
type Node = { props?: { children?: unknown; onClick?: () => void } };
/** test-only: clicks the button in an element tree whose first text is `label`. */
const click = (el: unknown, label: string): void => {
  if (Array.isArray(el)) { for (const c of el) click(c, label); return; }
  const p = (el as Node | null)?.props;
  if (!p) return;
  if (p.onClick && [p.children].flat()[0] === label) p.onClick(); else click(p.children, label);
};

describe("note authors on the page", () => {
  test("a row shows its writer when that is not the owner, no chip for an old note, and in its time's tooltip who else edited it last", () => {
    const out = renderToStaticMarkup(createElement(NotesList, { ...listProps, items: [
      meta({ id: "id000001", title: "Mine", createdBy: "owner", updatedBy: "manager:abcdef123456" }),
      meta({ id: "id000002", title: "Old" }),
      meta({ id: "id000003", title: "Theirs", createdBy: "manager:abcdef123456" }),
    ] }));
    expect(out).toContain("Written by Manager");
    expect(out).toContain("\nEdited by Manager");
    expect(out).not.toContain("manager abcdef12");
    expect(out).not.toContain("Unknown");
    expect(out.match(/Written by /g)).toHaveLength(1);
  });
  test("the header says edited by X and when, only when the last editor differs", () => {
    const other = renderToStaticMarkup(createElement(NoteAuthorLine, { note: { createdBy: "device:0a1b Phone", updatedBy: "worker:coder@abcdef123456", updated: "2026-12-18T11:55:00Z" }, now: NOW }));
    expect(other).toContain('title="Written by you on Phone"'); // the owner is "You" on every device
    expect(other).toContain(">You</span>");
    expect(other).not.toContain("(device)");
    expect(renderToStaticMarkup(createElement(NoteAuthorLine, { note: { createdBy: "owner", updatedBy: "device:0a1b Phone", updated: "2026-12-18T11:55:00Z" }, now: NOW }))).not.toContain("edited by");
    expect(other).toContain("edited by coder of Manager, 5 min ago");
    expect(renderToStaticMarkup(createElement(NoteAuthorLine, { note: { createdBy: "owner", updatedBy: "owner", updated: "2026-12-18T11:55:00Z" }, now: NOW }))).not.toContain("edited by");
    expect(editedByOther({ createdBy: undefined, updatedBy: "owner" })).toBe(true);
    expect(editedByOther({ createdBy: "owner", updatedBy: undefined })).toBe(false);
  });
  test("Written by shows the chosen kind and writer with counts, and offers only writers of that kind", () => {
    const authors = ["owner", "manager:abc", "manager:def", "worker:coder@abc"];
    const out = renderToStaticMarkup(createElement(NoteAuthorOptions, { by: "managers", author: "manager:abc", authors, counts: { me: 9, managers: 3, workers: 1 }, onChange: noop }));
    expect(out).toMatch(/aria-pressed="true"[^>]*>Managers<span[^>]*>3</);
    expect(out.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(out).toContain('<option value="manager:abc" selected="">');
    expect(out.match(/<option /g)).toHaveLength(3); // any writer and the two managers
    expect(renderToStaticMarkup(createElement(NoteAuthorOptions, { by: null, author: null, authors: ["owner"], onChange: noop }))).not.toContain("<select");
  });
  test("choosing a kind drops a writer of another kind and keeps one of its own", () => {
    const sent: unknown[] = [];
    // NoteAuthorOptions reads the managers' names with a hook, so it is called through a render; the buttons are found in its element tree.
    const Probe = () => { const el = NoteAuthorOptions({ by: null, author: "manager:abc", authors: [], onChange: (p) => sent.push(p) }); click(el, "Helpers"); click(el, "Managers"); return el; };
    renderToStaticMarkup(createElement(Probe));
    expect(sent).toEqual([{ by: "workers", author: null }, { by: "managers", author: "manager:abc" }]);
  });
});

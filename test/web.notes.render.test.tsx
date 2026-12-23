import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NoteMeta } from "../src/notes/notes.types.ts";
import { NoteConflictBanner } from "../src/web/components/notes.conflict.tsx";
import { NoteDecisions } from "../src/web/components/notes.decisions.tsx";
import { NoteItems } from "../src/web/components/notes.items.tsx";
import { NotesList } from "../src/web/components/notes.list.tsx";
import { NewNote } from "../src/web/components/notes.new.tsx";
import { NoteNoticeBar } from "../src/web/components/notes.notice.tsx";
import { SlashMenu } from "../src/web/components/notes.slash.menu.tsx";
import { NotesTrash } from "../src/web/components/notes.trash.tsx";
import { filterSlash } from "../src/web/lib/notes.slash.ts";
import { actionItems, NO_FILTER } from "../src/web/lib/notes.view.ts";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const meta = (o: Partial<NoteMeta>): NoteMeta => ({ id: "id000001", project: "_global", path: "x.md", title: "T", tags: [], pinned: false, template: "none", created: "2026-12-10T08:00:00Z", updated: "2026-12-18T11:00:00Z", ...o });
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const noop = () => undefined;

const listProps = { total: 3, loading: false, error: null, selectedId: null, filter: NO_FILTER, onFilter: noop, now: NOW, onOpen: noop };

describe("notes list", () => {
  const items = [meta({ id: "id000001", title: "Plain note", tags: ["work"] }), meta({ id: "id000002", title: "Pinned note", pinned: true, tags: ["work", "idea"] }), meta({ id: "id000003", title: "Newer note", updated: "2026-12-18T11:50:00Z" })];
  test("shows search, tags, the pinned note first and when each changed", () => {
    const out = html(createElement(NotesList, { ...listProps, items }));
    expect(out).toContain('aria-label="Search notes and recordings"');
    expect(out).toContain('placeholder="Notes and recordings"');
    expect(out).toContain("#work");
    expect(out).toContain("Pinned");
    expect(out.indexOf("Pinned note")).toBeLessThan(out.indexOf("Newer note"));
    expect(out.indexOf("Newer note")).toBeLessThan(out.indexOf("Plain note"));
    expect(out).toContain("10 min ago");
    expect(out).toContain("Created");
  });
  describe("a search hit in what was said", () => {
    const said = (text: string, q: string) => html(createElement(NotesList, { ...listProps, filter: { ...NO_FILTER, q }, items: [meta({ title: "Budget call", excerpt: "Written text", heard: { in: "recording", n: 2, text } })] }));
    test("shows the spoken piece with the words marked, labelled Said, also when the title matched", () => {
      const out = said("so the budget is agreed", "budget");
      expect(out).toContain('<span class="sr-only">Said: </span>');
      expect(out).toMatch(/so the <mark[^>]*>budget<\/mark> is agreed/);
      expect(out).not.toContain("Written text");
      expect(out).toContain("Budget call");
    });
    test("markup in the spoken piece stays text", () => {
      const out = said('<img src=x onerror="go()"> budget <b>', "budget");
      expect(out).not.toContain("<img");
      expect(out).not.toContain("<b>");
      expect(out).toContain("&lt;img src=x");
    });
    test("without a search the row is as usual", () => {
      const out = said("so the budget is agreed", "");
      expect(out).toContain("Written text");
      expect(out).not.toContain("Said:");
    });
  });
  test("an empty list says so, and a long one says how many are shown", () => {
    expect(html(createElement(NotesList, { ...listProps, items: [], total: 0 }))).toContain("No notes yet");
    expect(html(createElement(NotesList, { ...listProps, items: items.slice(0, 1), total: 120 }))).toContain("Showing 1 of 120");
  });
  test("marks the open note and the chosen tag", () => {
    const out = html(createElement(NotesList, { ...listProps, items, selectedId: "id000002", filter: { ...NO_FILTER, tag: "work" } }));
    expect(out).toContain('aria-current="true"');
    expect(out).toContain('aria-label="Remove filter: #work"');
  });
  test("each group header has its count and opens and closes; the count is of the whole group, not of the rows drawn", () => {
    const many = Array.from({ length: 70 }, (_, i) => meta({ id: `many${String(i).padStart(4, "0")}`, updated: "2026-12-18T10:00:00Z" }));
    const out = html(createElement(NotesList, { ...listProps, items: many, total: 70 }));
    expect(out).toMatch(/<h3[^>]*sticky[^>]*><button type="button" aria-expanded="true" aria-controls="[^"]+"/);
    expect(out).toContain("70<span class=\"sr-only\"> notes</span>");
    expect(out.match(/<li /g)).toHaveLength(60); // the page draws enough rows that its groups are in sight
    expect(html(createElement(NotesList, { ...listProps, items: many, total: 70, surface: "panel" })).match(/<li /g)).toHaveLength(20);
    expect(out).toContain("Show more (10 left)");
  });
  test("when the host has more notes than it sent, only the last date group says so with a +", () => {
    const out = html(createElement(NotesList, { ...listProps, total: 250, items: [meta({ id: "id000001", updated: "2026-12-18T10:00:00Z" }), meta({ id: "id000002", updated: "2026-10-01T10:00:00Z" })] }));
    expect(out.match(/1\+<span/g)).toHaveLength(1);
    expect(out.indexOf("October 2026")).toBeLessThan(out.search(/1\+<span/));
  });
  test("a closed group stays closed: its header and count show, its rows are not rendered", () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => (k === "cm.notes.groups" ? '{"by":"kind","closed":["kind:text"]}' : null), setItem: noop } });
    try {
      const out = html(createElement(NotesList, { ...listProps, total: 2, items: [meta({ id: "id000001", title: "Hidden one", kind: "text" }), meta({ id: "id000002", title: "Spoken one", kind: "voice" })] }));
      expect(out).toContain('aria-expanded="false" aria-controls');
      expect(out).toContain('aria-label="Text"');
      expect(out).not.toContain("Hidden one");
      expect(out).toContain("Spoken one");
    } finally { if (real) Object.defineProperty(globalThis, "localStorage", real); else delete (globalThis as { localStorage?: unknown }).localStorage; }
  });
  test("a failed read keeps the rows under the message", () => {
    const out = html(createElement(NotesList, { ...listProps, items, error: "Can't reach the host. Showing the last list." }));
    expect(out).toContain('role="alert"');
    expect(out).toContain("Plain note");
  });
  test("the project shows in All projects only, and Global notes carry no label", () => {
    const n = [meta({ project: "-Users-me-Projects-shop" })];
    expect(html(createElement(NotesList, { ...listProps, items: n }))).toContain(">Projects-shop<");
    expect(html(createElement(NotesList, { ...listProps, items: n, filter: { ...NO_FILTER, scope: { kind: "project", id: "-Users-me-Projects-shop" } } }))).not.toContain("lucide-folder");
    expect(html(createElement(NotesList, { ...listProps, items }))).not.toContain("lucide-folder");
  });
  test("a row in the list shows that it is a recording and how long", () => {
    const n = meta({ id: "note000001", title: "Talk", created: "2026-12-22T07:00:00Z", updated: "2026-12-22T07:00:00Z", recording: { seconds: 3725, state: "ready" } });
    const out = html(createElement(NotesList, { ...listProps, items: [n], total: 1, now: Date.UTC(2026, 11, 22, 7, 0) }));
    expect(out).toContain('aria-label="Recording"');
    expect(out).toContain("1:02:05");
  });
});

describe("templates", () => {
  test("New note is closed until opened, then it is a button per template (checked in the model test)", () => {
    const out = html(createElement(NewNote, { disabled: false, busy: false, onCreate: noop }));
    expect(out).toContain("New note");
    expect(out).not.toContain("Meeting");
  });
});

describe("conflict banner", () => {
  test("says the note changed, that autosave is paused, and offers both ways out", () => {
    const out = html(createElement(NoteConflictBanner, { busy: false, onUseDisk: noop, onKeepMine: noop }));
    expect(out).toContain('role="alert"');
    expect(out).toContain("This note changed while you were editing.");
    expect(out).toContain("Autosave is paused");
    expect(out).toContain("Load the latest");
    expect(out).toContain("Keep mine");
  });
});

describe("action items and decisions", () => {
  const items = actionItems("- [ ] Call the bank\n- [x] Send the file (T-52)");
  test("a line without a task offers Make task; one that is a task links to its T-n", () => {
    const out = html(createElement(NoteItems, { items, canMake: true, onMake: async () => undefined, onMakeAll: async () => undefined, taskHref: (no) => `#/workspace?task=${no}` }));
    expect(out).toContain("Make task");
    expect(out.match(/Make task/g)).toHaveLength(1);
    expect(out).toContain('href="#/workspace?task=52"');
    expect(out).toContain("T-52");
  });
  test("Make task is off while a conflict waits", () => {
    expect(html(createElement(NoteItems, { items, canMake: false, onMake: async () => undefined, onMakeAll: async () => undefined, taskHref: () => "#" }))).toMatch(/<button[^>]*disabled[^>]*>Make task/);
  });
  test("a note without checklist lines or decisions shows neither section", () => {
    expect(html(createElement(NoteItems, { items: [], canMake: true, onMake: async () => undefined, onMakeAll: async () => undefined, taskHref: () => "#" }))).toBe("");
    expect(html(createElement(NoteDecisions, { items: [], canSave: true, onSave: async () => undefined }))).toBe("");
  });
  test("each decision can be saved to the brain", () => {
    const out = html(createElement(NoteDecisions, { items: [{ key: "use-sqlite", text: "Use SQLite" }], canSave: true, onSave: async () => undefined }));
    expect(out).toContain("Use SQLite");
    expect(out).toContain("Save decision to brain");
  });
});

describe("slash menu, trash and notices", () => {
  test("the slash menu is a listbox in the top layer with the matching items", () => {
    const view = { items: filterSlash("tab"), rect: null, pick: noop };
    const out = html(createElement(SlashMenu, { view, index: 0, onHover: noop }));
    expect(out).toContain('popover="manual"');
    expect(out).toContain('role="listbox"');
    expect(out).toContain("Table");
    expect(out).not.toContain("Heading 1");
    expect(html(createElement(SlashMenu, { view: { items: [], rect: null, pick: noop }, index: 0, onHover: noop }))).toContain("Nothing matches");
  });
  test("the trash lists deleted notes with Restore", () => {
    const out = html(createElement(NotesTrash, { items: [meta({ title: "Gone note" })], now: NOW, busy: false, onRestore: noop }));
    expect(out).toContain("Gone note");
    expect(out).toContain("Restore");
    expect(html(createElement(NotesTrash, { items: [], now: NOW, busy: false, onRestore: noop }))).toContain("The trash is empty.");
  });
  test("a notice shows its words and link; an error is announced as an alert", () => {
    const ok = html(createElement(NoteNoticeBar, { notice: { tone: "success", text: "Made task T-9.", href: "#/workspace?task=9", linkText: "Open T-9" }, onClose: noop }));
    expect(ok).toContain('role="status"');
    expect(ok).toContain('href="#/workspace?task=9"');
    expect(html(createElement(NoteNoticeBar, { notice: { tone: "danger", text: "No." }, onClose: noop }))).toContain('role="alert"');
    expect(html(createElement(NoteNoticeBar, { notice: null, onClose: noop }))).toBe("");
  });
});

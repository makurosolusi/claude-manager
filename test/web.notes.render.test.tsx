import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NoteMeta } from "../src/notes/notes.types.ts";
import { NoteActions } from "../src/web/components/notes.actions.tsx";
import { NoteConflictBanner } from "../src/web/components/notes.conflict.tsx";
import { NoteDecisions } from "../src/web/components/notes.decisions.tsx";
import { NoteItems } from "../src/web/components/notes.items.tsx";
import { NotesList } from "../src/web/components/notes.list.tsx";
import { NewNote } from "../src/web/components/notes.new.tsx";
import { NoteNoticeBar } from "../src/web/components/notes.notice.tsx";
import { SlashMenu } from "../src/web/components/notes.slash.menu.tsx";
import { NotesTrash } from "../src/web/components/notes.trash.tsx";
import { filterSlash } from "../src/web/lib/notes.slash.ts";
import { actionItems } from "../src/web/lib/notes.view.ts";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const meta = (o: Partial<NoteMeta>): NoteMeta => ({ id: "id000001", project: "_global", path: "x.md", title: "T", tags: [], pinned: false, template: "none", created: "2026-12-10T08:00:00Z", updated: "2026-12-18T11:00:00Z", ...o });
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const noop = () => undefined;

const listProps = { total: 3, loading: false, error: null, selectedId: null, query: "", tag: null, now: NOW, onQuery: noop, onTag: noop, onOpen: noop, empty: "No notes here yet." };

describe("notes list", () => {
  const items = [meta({ id: "id000001", title: "Plain note", tags: ["work"] }), meta({ id: "id000002", title: "Pinned note", pinned: true, tags: ["work", "idea"] }), meta({ id: "id000003", title: "Newer note", updated: "2026-12-18T11:50:00Z" })];
  test("shows search, tags, the pinned note first and when each changed", () => {
    const out = html(createElement(NotesList, { ...listProps, items }));
    expect(out).toContain('aria-label="Search notes"');
    expect(out).toContain("#work");
    expect(out).toContain("Pinned");
    expect(out.indexOf("Pinned note")).toBeLessThan(out.indexOf("Newer note"));
    expect(out.indexOf("Newer note")).toBeLessThan(out.indexOf("Plain note"));
    expect(out).toContain("10 min ago");
    expect(out).toContain("Created");
  });
  test("an empty list says so, and a long one says how many are shown", () => {
    expect(html(createElement(NotesList, { ...listProps, items: [], total: 0 }))).toContain("No notes here yet.");
    expect(html(createElement(NotesList, { ...listProps, items: items.slice(0, 1), total: 120 }))).toContain("Showing 1 of 120");
  });
  test("marks the open note and the chosen tag", () => {
    const out = html(createElement(NotesList, { ...listProps, items, selectedId: "id000002", tag: "work" }));
    expect(out).toContain('aria-current="true"');
    expect(out).toContain('aria-pressed="true"');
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
    const out = html(createElement(NoteItems, { items, canMake: true, onMake: async () => undefined, taskHref: (no) => `#/workspace?task=${no}` }));
    expect(out).toContain("Make task");
    expect(out.match(/Make task/g)).toHaveLength(1);
    expect(out).toContain('href="#/workspace?task=52"');
    expect(out).toContain("T-52");
  });
  test("Make task is off while a conflict waits", () => {
    expect(html(createElement(NoteItems, { items, canMake: false, onMake: async () => undefined, taskHref: () => "#" }))).toMatch(/<button[^>]*disabled[^>]*>Make task/);
  });
  test("a note without checklist lines or decisions shows neither section", () => {
    expect(html(createElement(NoteItems, { items: [], canMake: true, onMake: async () => undefined, taskHref: () => "#" }))).toBe("");
    expect(html(createElement(NoteDecisions, { items: [], canSave: true, onSave: async () => undefined }))).toBe("");
  });
  test("each decision can be saved to the brain", () => {
    const out = html(createElement(NoteDecisions, { items: [{ key: "use-sqlite", text: "Use SQLite" }], canSave: true, onSave: async () => undefined }));
    expect(out).toContain("Use SQLite");
    expect(out).toContain("Save decision to brain");
  });
});

describe("slash menu, actions, trash and notices", () => {
  test("the slash menu is a listbox in the top layer with the matching items", () => {
    const view = { items: filterSlash("tab"), rect: null, pick: noop };
    const out = html(createElement(SlashMenu, { view, index: 0, onHover: noop }));
    expect(out).toContain('popover="manual"');
    expect(out).toContain('role="listbox"');
    expect(out).toContain("Table");
    expect(out).not.toContain("Heading 1");
    expect(html(createElement(SlashMenu, { view: { items: [], rect: null, pick: noop }, index: 0, onHover: noop }))).toContain("Nothing matches");
  });
  test("the actions bar has Pin, History, Summarise with manager, Promote and Delete", () => {
    const out = html(createElement(NoteActions, { pinned: false, historyOpen: false, busy: false, onPin: noop, onHistory: noop, onSummarise: noop, onPromote: noop, onTrash: noop }));
    for (const label of ["Pin", "History", "Summarise with manager", "Promote", "Delete"]) expect(out).toContain(label);
    expect(html(createElement(NoteActions, { pinned: true, historyOpen: false, busy: false, onPin: noop, onHistory: noop, onSummarise: noop, onPromote: noop, onTrash: noop }))).toContain("Unpin");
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

import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dropNote, locate, NOTE_EXCERPT_CHARS, notesDbPath, openNotesIndex, putNote, queryNotes, rebuild, refresh, type NotesIndex } from "../src/notes/notes.index.ts";
import { createNote, saveNote, statOf } from "../src/notes/notes.store.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = new Date(Date.UTC(2026, 11, 18, 10, 0, 0));

/** Three notes in two projects; the index is filled from the files. test-only fixtures */
function seed(ix: NotesIndex) {
  const a = createNote({ project: "-proj-a", title: "Sprint planning", body: "We agreed to ship the parser on Friday.\n", tags: ["Work", "planning"] }, NOW);
  const b = createNote({ project: "-proj-a", title: "Groceries", body: "milk and 100% oat_drink\n", tags: ["home"] }, new Date(NOW.getTime() + 1000));
  const c = createNote({ title: "Parser ideas", body: "tokenizer first\n", tags: ["work"] }, new Date(NOW.getTime() + 2000));
  saveNote({ project: "_global", file: c.path }, { pinned: true }, { now: NOW.getTime() + 3000 });
  refresh(ix);
  return { a, b, c };
}
const ids = (r: { items: { id: string }[] }) => r.items.map((i) => i.id).sort();

describe.each([[true, "fts5"], [false, "like"]] as const)("search with fts=%s", (fts, mode) => {
  const open = () => openNotesIndex({ fts });
  test(`finds by word, prefix, tag and project (${mode})`, () => {
    const ix = open();
    // A SQLite without FTS5 makes the first case meaningless; the LIKE case always runs.
    if (fts && !ix.fts) return;
    expect(ix.fts).toBe(fts);
    const { a, b, c } = seed(ix);
    expect(ids(queryNotes(ix, { q: "parser" }))).toEqual([a.id, c.id].sort());
    expect(queryNotes(ix, { q: "parser" }).search).toBe(mode);
    expect(ids(queryNotes(ix, { q: "tokeniz" }))).toEqual([c.id]);
    expect(ids(queryNotes(ix, { q: "100% oat_drink" }))).toEqual([b.id]);
    expect(ids(queryNotes(ix, { q: "parser", project: "-proj-a" }))).toEqual([a.id]);
    expect(ids(queryNotes(ix, { tag: "work" }))).toEqual([a.id, c.id].sort());
    expect(queryNotes(ix, { q: "zzz-nothing" }).total).toBe(0);
    expect(queryNotes(ix, { q: "\"" }).items).toEqual([]); // nothing searchable: no match, no SQL error
    expect(queryNotes(ix, { q: "x" }).search).toBe(mode);
  });
  test(`pinned first, filters and pages (${mode})`, () => {
    const ix = open();
    if (fts && !ix.fts) return;
    const { a, b, c } = seed(ix);
    expect(queryNotes(ix, {}).items.map((i) => i.id)).toEqual([c.id, b.id, a.id]); // pinned, then newest
    expect(queryNotes(ix, { pinned: true }).items.map((i) => i.id)).toEqual([c.id]);
    expect(queryNotes(ix, { pinned: false }).total).toBe(2);
    const p1 = queryNotes(ix, { limit: 2 });
    const p2 = queryNotes(ix, { limit: 2, offset: 2 });
    expect([...p1.items, ...p2.items].map((i) => i.id)).toEqual([c.id, b.id, a.id]);
    expect(p1.total).toBe(3);
    expect(queryNotes(ix, { limit: 1000 }).items).toHaveLength(3);
  });
  test(`an edited, trashed or lost index follows the files (${mode})`, () => {
    const ix = open();
    if (fts && !ix.fts) return;
    const { a } = seed(ix);
    const loc = { project: "-proj-a", file: a.path };
    const edited = saveNote(loc, { body: "now about hiring\n" }, { now: NOW.getTime() + 9000 });
    putNote(ix, edited, statOf(loc));
    expect(queryNotes(ix, { q: "hiring" }).total).toBe(1);
    expect(queryNotes(ix, { q: "Friday" }).total).toBe(0);
    dropNote(ix, a.id);
    expect(locate(ix, a.id)).toBeNull();
    expect(refresh(ix)).toBe(1); // read back from the file
    expect(locate(ix, a.id)).toEqual({ project: "-proj-a", file: a.path });
    ix.db.close();
    rmSync(notesDbPath(), { force: true });
    rmSync(`${notesDbPath()}-wal`, { force: true });
    rmSync(`${notesDbPath()}-shm`, { force: true });
    const again = open();
    expect(queryNotes(again, {}).total).toBe(0);
    rebuild(again);
    expect(queryNotes(again, {}).total).toBe(3);
    expect(queryNotes(again, { q: "hiring" }).total).toBe(1);
  });
});

test("a file edited outside the host is picked up by refresh; a file that went is dropped", () => {
  const ix = openNotesIndex();
  const { c } = seed(ix);
  const abs = join(process.env.CLAUDE_MANAGER_HOME!, "notes", "_global", c.path);
  writeFileSync(abs, `---\nid: ${c.id}\ntitle: Parser ideas\ntemplate: none\ntags: work\npinned: true\ncreated: ${c.created}\nupdated: ${c.updated}\n---\nrewritten elsewhere, longer\n`);
  expect(refresh(ix)).toBe(1);
  expect(queryNotes(ix, { q: "elsewhere" }).total).toBe(1);
  rmSync(abs);
  refresh(ix);
  expect(queryNotes(ix, {}).total).toBe(2);
});

test("kinds filter the list, and each facet is counted with every other filter but not its own", () => {
  const ix = openNotesIndex();
  const { a, b, c } = seed(ix); // a: -proj-a work planning; b: -proj-a home; c: _global work, pinned
  const ids_ = { recording: new Set([a.id]), voice: new Set([a.id, b.id]) };
  expect(ids(queryNotes(ix, { kind: "recording" }, ids_))).toEqual([a.id]);
  expect(ids(queryNotes(ix, { kind: "voice" }, ids_))).toEqual([b.id]); // a recording is not also a voice note
  expect(ids(queryNotes(ix, { kind: "text" }, ids_))).toEqual([c.id]);
  expect(queryNotes(ix, {}, ids_).facets).toEqual({
    kind: { recording: 1, voice: 1, text: 1 },
    by: { me: 0, managers: 0, workers: 0 },
    tags: [{ tag: "work", count: 2 }, { tag: "home", count: 1 }, { tag: "planning", count: 1 }],
    projects: [{ project: "-proj-a", count: 2 }, { project: "_global", count: 1 }],
  });
  const combined = queryNotes(ix, { project: "-proj-a", tag: "work", kind: "recording", q: "parser" }, ids_);
  expect(combined.total).toBe(1);
  expect(combined.facets!.kind).toEqual({ recording: 1, voice: 0, text: 0 });
  expect(combined.facets!.tags).toEqual([{ tag: "planning", count: 1 }, { tag: "work", count: 1 }]);
  expect(combined.facets!.projects).toEqual([{ project: "-proj-a", count: 1 }]);
  const narrowed = queryNotes(ix, { tag: "work", kind: "text" }, ids_).facets!;
  expect(narrowed.kind).toEqual({ recording: 1, voice: 0, text: 1 });
  expect(narrowed.tags).toEqual([{ tag: "work", count: 1 }]);
  expect(narrowed.projects).toEqual([{ project: "_global", count: 1 }]);
  ix.db.run("UPDATE notes SET created_by = 'manager:x' WHERE id = ?", [c.id]);
  expect(queryNotes(ix, { by: "me" }, ids_).facets!.by).toEqual({ me: 0, managers: 1, workers: 0 });
});

test("list rows carry the start of the body as excerpt, and none for an empty body", () => {
  const ix = openNotesIndex({ fts: false });
  const { a } = seed(ix);
  const long = createNote({ title: "Long", body: `${"x".repeat(NOTE_EXCERPT_CHARS)}TAIL` }, NOW);
  const blank = createNote({ title: "Blank", body: "" }, NOW);
  refresh(ix);
  const byId = new Map(queryNotes(ix, {}).items.map((i) => [i.id, i]));
  expect(byId.get(a.id)!.excerpt).toBe("We agreed to ship the parser on Friday.\n");
  expect(byId.get(long.id)!.excerpt).toBe("x".repeat(NOTE_EXCERPT_CHARS));
  expect(byId.get(blank.id)).not.toHaveProperty("excerpt");
  expect(byId.get(a.id)).not.toHaveProperty("body");
});

test("a file with no front matter is skipped with a log line, not indexed", () => {
  const ix = openNotesIndex();
  seed(ix);
  writeFileSync(join(process.env.CLAUDE_MANAGER_HOME!, "notes", "_global", "stray.md"), "just text");
  const log: string[] = [];
  refresh(ix, (l) => log.push(l));
  expect(log.join("\n")).toContain("stray.md not indexed");
  expect(queryNotes(ix, {}).total).toBe(3);
});

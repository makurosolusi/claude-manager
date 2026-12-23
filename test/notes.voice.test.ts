import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openNotesIndex } from "../src/notes/notes.index.ts";
import { startNotes } from "../src/notes/notes.host.ts";
import { startRecording } from "../src/notes/notes.rec.store.ts";
import { createNote } from "../src/notes/notes.store.ts";
import type { Note, NotesPage } from "../src/notes/notes.types.ts";
import { addSpoken, NOTE_SPOKEN_MAX, readSpoken, voiceIds } from "../src/notes/notes.voice.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = new Date(Date.UTC(2026, 11, 18, 10, 0, 0));
const home = () => process.env.CLAUDE_MANAGER_HOME!;
const voiceFile = (project: string, id: string) => join(home(), "notes", project, ".voice", `${id}.json`);
const note = (title: string, project = "_global") => createNote({ project, title, body: "typed\n" }, NOW);

function setup() {
  const log: string[] = [];
  const host = startNotes({ log: (l) => log.push(l), tasks: null, index: openNotesIndex({ path: join(home(), "t.db") }), everyMs: 3_600_000, now: () => 1000 });
  const run = async <T>(verb: string, args: unknown): Promise<T> => (await (host.handlers as Record<string, (a: unknown, c: unknown) => unknown>)[verb]!(args, {})) as T;
  return { host, run, log };
}

describe("notes.voice", () => {
  test("keeps each passage unchanged, in order, in a 0600 file beside the note", () => {
    const n = note("Spoken", "-proj-a");
    expect(readSpoken("-proj-a", n.id)).toEqual([]);
    addSpoken("-proj-a", n.id, "  um, first  ", 1);
    addSpoken("-proj-a", n.id, "second\nline", 2);
    expect(readSpoken("-proj-a", n.id)).toEqual([{ at: 1, text: "  um, first  " }, { at: 2, text: "second\nline" }]);
    expect(JSON.parse(readFileSync(voiceFile("-proj-a", n.id), "utf8")).v).toBe(1);
    expect(statSync(voiceFile("-proj-a", n.id)).mode & 0o777).toBe(0o600);
    expect([...voiceIds()]).toEqual([n.id]);
  });

  test("refuses empty, too long and unsafe input", () => {
    const n = note("x");
    expect(() => addSpoken("_global", n.id, "   ", 1)).toThrow("text");
    expect(() => addSpoken("_global", n.id, "a".repeat(NOTE_SPOKEN_MAX + 1), 1)).toThrow("text");
    addSpoken("_global", n.id, "a".repeat(NOTE_SPOKEN_MAX), 1);
    for (const id of ["../../etc", "a/b", "..", "", "ABCDEFGH"]) {
      expect(() => addSpoken("_global", id, "x", 1)).toThrow("note id");
      expect(readSpoken("_global", id)).toEqual([]);
    }
    expect(() => addSpoken("..", n.id, "x", 1)).toThrow("project");
  });

  test("a .voice folder that is a symlink is neither written nor listed", () => {
    const n = note("x");
    const out = join(home(), "out");
    mkdirSync(out);
    writeFileSync(join(out, `${n.id}.json`), "{}");
    symlinkSync(out, join(home(), "notes", "_global", ".voice"));
    expect(() => addSpoken("_global", n.id, "x", 1)).toThrow("symlink");
    const log: string[] = [];
    expect([...voiceIds((l) => log.push(l))]).toEqual([]);
    expect(log).toHaveLength(1);
  });

  test("a broken file reads as no passages with a log line, and is not overwritten", () => {
    const n = note("x");
    addSpoken("_global", n.id, "kept", 1);
    for (const bad of ["{not json", '{"v":1,"items":[{"at":"no"}]}', '{"v":2,"items":[]}']) {
      writeFileSync(voiceFile("_global", n.id), bad);
      const log: string[] = [];
      expect(readSpoken("_global", n.id, (l) => log.push(l))).toEqual([]);
      expect(log.join()).toContain(n.id);
      expect(() => addSpoken("_global", n.id, "new", 2)).toThrow(n.id);
      expect(readFileSync(voiceFile("_global", n.id), "utf8")).toBe(bad);
    }
  });
});

describe("kinds on the host", () => {
  test("each note says its kind; recording wins over voice; nothing is written into the markdown or notes.db", async () => {
    const { host, run } = setup();
    const [text, voice, rec] = [note("Text"), note("Voice"), note("Rec")];
    const md = () => readFileSync(join(home(), "notes", "_global", voice.path), "utf8");
    const before = md();
    startRecording({ note: rec.id, project: "_global" }, Date.now(), () => null);
    await run("notes.voice.add", { id: voice.id, text: "SPOKENWORD" });
    await run("notes.voice.add", { id: rec.id, text: "over a recording" });
    const page = await run<NotesPage>("notes.list", {});
    expect(Object.fromEntries(page.items.map((i) => [i.id, i.kind]))).toEqual({ [text.id]: "text", [voice.id]: "voice", [rec.id]: "recording" });
    expect(page.facets!.kind).toEqual({ recording: 1, voice: 1, text: 1 });
    expect((await run<NotesPage>("notes.list", { kind: "voice" })).items.map((i) => i.id)).toEqual([voice.id]);
    expect((await run<NotesPage>("notes.list", { q: "SPOKENWORD" })).total).toBe(0);
    expect(md()).toBe(before);
    for (const f of ["t.db", "t.db-wal"]) expect(readFileSync(join(home(), f)).includes("SPOKENWORD")).toBe(false);
    expect((await run<{ note: Note }>("notes.get", { id: voice.id })).note).toMatchObject({ kind: "voice", spoken: [{ at: 1000, text: "SPOKENWORD" }] });
    expect((await run<{ note: Note }>("notes.get", { id: text.id })).note).not.toHaveProperty("spoken");
    host.dispose();
  });

  test("trash and restore keep the spoken text; a trashed note takes no more of it", async () => {
    const { host, run } = setup();
    const n = note("Voice");
    await run("notes.voice.add", { id: n.id, text: "first" });
    await run("notes.trash", { id: n.id });
    expect((await run<NotesPage>("notes.list", { trashed: true })).items[0]!.kind).toBe("voice");
    expect((await run<NotesPage>("notes.list", {})).facets!.kind.voice).toBe(0);
    await expect(run("notes.voice.add", { id: n.id, text: "late" })).rejects.toThrow(n.id);
    await run("notes.restore", { id: n.id });
    expect((await run<{ note: Note }>("notes.get", { id: n.id })).note).toMatchObject({ kind: "voice", spoken: [{ at: 1000, text: "first" }] });
    host.dispose();
  });

  test("one broken .voice file does not fail the list or the note", async () => {
    const { host, run, log } = setup();
    const n = note("Voice");
    await run("notes.voice.add", { id: n.id, text: "first" });
    writeFileSync(voiceFile("_global", n.id), "{broken");
    expect((await run<NotesPage>("notes.list", {})).items[0]!.kind).toBe("voice");
    expect((await run<{ note: Note }>("notes.get", { id: n.id })).note).not.toHaveProperty("spoken");
    expect(log.join()).toContain(n.id);
    host.dispose();
  });
});

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { assetPath, checkImage, stageNoteImage, STAGING_TTL_MS, storeStaged, sweepStaging } from "../src/notes/notes.assets.ts";
import { decisionsOf, parseNote, renderNote } from "../src/notes/notes.parse.ts";
import { confine, notesRoot } from "../src/notes/notes.paths.ts";
import { createNote, etagOf, filesOf, readNote, restoreNote, restoreVersion, saveNote, trashedIn, trashNote, versionsOf } from "../src/notes/notes.store.ts";
import { NOTE_HISTORY_KEEP, NOTE_IMAGE_MAX_BYTES, NOTE_SNAPSHOT_GAP_MS } from "../src/notes/notes.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T0 = Date.UTC(2026, 11, 18, 10, 0, 0);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]); // test-only: png magic bytes
const code = (fn: () => unknown): string | undefined => { try { fn(); } catch (e) { return e instanceof CliError ? e.reason : "other"; } };

describe("front matter", () => {
  test("a header and body round-trip", () => {
    const text = renderNote({ id: "abc12345", title: "Plan: Q1", template: "meeting", tags: ["a", "b"], pinned: true, created: "2026-01-01T00:00:00.000Z", updated: "2026-01-02T00:00:00.000Z" }, "# hi\n- [ ] x\n");
    const p = parseNote(text)!;
    expect(p.header).toEqual({ id: "abc12345", title: "Plan: Q1", template: "meeting", tags: ["a", "b"], pinned: true, created: "2026-01-01T00:00:00.000Z", updated: "2026-01-02T00:00:00.000Z" });
    expect(p.body).toBe("# hi\n- [ ] x\n");
    expect(parseNote("no front matter")).toBeNull();
  });
  test("decisions are the bullets under ## Decisions, not checklist lines", () => {
    const text = "## Notes\n- x\n## Decisions\n- Use SQLite\n- [ ] a task\n* Ship Friday\n- Use SQLite\n## Next\n- later\n";
    expect(decisionsOf(text)).toEqual([{ key: "use-sqlite", text: "Use SQLite" }, { key: "ship-friday", text: "Ship Friday" }, { key: "use-sqlite-2", text: "Use SQLite" }]);
  });
});

describe("storage", () => {
  test("create from a template writes a 0600 file in a 0700 project folder", () => {
    const n = createNote({ project: "-proj-a", template: "meeting", title: "Standup" }, new Date(T0));
    expect(n.path).toBe("2026-12-18-standup.md");
    expect(n.body).toContain("## Decisions");
    const dir = join(notesRoot(), "-proj-a");
    expect(statSync(join(dir, n.path)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readNote({ project: "-proj-a", file: n.path })).toEqual(n);
    expect(createNote({ project: "-proj-a", title: "Standup" }, new Date(T0)).path).toBe("2026-12-18-standup-2.md");
  });
  test("an update is atomic: no temp file is left, and the etag changes", () => {
    const n = createNote({ title: "A" }, new Date(T0));
    const loc = { project: "_global", file: n.path };
    const next = saveNote(loc, { body: "hello" }, { etag: n.etag, now: T0 + 1 });
    expect(next.etag).not.toBe(n.etag);
    expect(next.etag).toBe(etagOf(readFileSync(join(notesRoot(), "_global", n.path), "utf8")));
    expect(readdirSync(join(notesRoot(), "_global")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
  test("a stale etag is a conflict and writes nothing", () => {
    const n = createNote({ title: "A" }, new Date(T0));
    const loc = { project: "_global", file: n.path };
    saveNote(loc, { body: "one" }, { etag: n.etag, now: T0 + 1 });
    expect(code(() => saveNote(loc, { body: "two" }, { etag: n.etag, now: T0 + 2 }))).toBe("conflict");
    expect(readNote(loc).body).toBe("one");
  });
  test("a title that is empty or too long, and a body over the cap, are refused", () => {
    expect(code(() => createNote({ title: "   " }, new Date(T0)))).toBe("invalid");
    expect(code(() => createNote({ title: "x".repeat(201) }, new Date(T0)))).toBe("invalid");
    expect(code(() => createNote({ title: "ok", body: "x".repeat(512 * 1024 + 1) }, new Date(T0)))).toBe("invalid");
  });
  test("trash moves the file, restore brings it back", () => {
    const n = createNote({ project: "-p", title: "Gone" }, new Date(T0));
    trashNote({ project: "-p", file: n.path }, n.id);
    expect(filesOf("-p")).toEqual([]);
    expect(existsSync(join(notesRoot(), "-p", ".trash", `${n.id}.md`))).toBe(true);
    expect(trashedIn(n.id)).toBe("-p");
    const back = restoreNote("-p", n.id);
    expect(back.id).toBe(n.id);
    expect(back.body).toBe(n.body);
    expect(filesOf("-p")).toEqual([back.path]);
    expect(trashedIn(n.id)).toBeNull();
  });
  test("versions: one per gap, the newest NOTE_HISTORY_KEEP kept, a restore keeps the text it replaces", () => {
    const n = createNote({ title: "V" }, new Date(T0));
    const loc = { project: "_global", file: n.path };
    saveNote(loc, { body: "v1" }, { now: T0 + 1 });
    saveNote(loc, { body: "v2" }, { now: T0 + 2 }); // inside the gap: no second snapshot
    expect(versionsOf("_global", n.id)).toHaveLength(1);
    const total = NOTE_HISTORY_KEEP + 7;
    for (let i = 0; i < total; i++) saveNote(loc, { body: `body ${i}` }, { now: T0 + (i + 1) * (NOTE_SNAPSHOT_GAP_MS + 1) });
    const kept = versionsOf("_global", n.id);
    expect(kept).toHaveLength(NOTE_HISTORY_KEEP);
    expect(readdirSync(join(notesRoot(), "_global", ".history", n.id))).toHaveLength(NOTE_HISTORY_KEEP);
    expect(kept[0]!.ts).toBeGreaterThan(kept[1]!.ts);
    const old = kept[2]!;
    const before = versionsOf("_global", n.id).length;
    const restored = restoreVersion(loc, n.id, old.ts, { now: T0 + 10 ** 9 });
    expect(restored.body).toMatch(/^body \d+$/);
    expect(before).toBe(NOTE_HISTORY_KEEP);
    expect(versionsOf("_global", n.id)).toHaveLength(NOTE_HISTORY_KEEP);
    expect(code(() => restoreVersion(loc, n.id, 12345, { now: T0 }))).toBe("not_found");
  });
});

describe("path guard", () => {
  test("refuses .., separators, odd names and bad project keys", () => {
    for (const bad of ["..", "a/../b", "a/b", ".", "", "x\0y", "a..b.md"]) expect(code(() => confine("_global", [bad]))).toBe("invalid");
    for (const bad of ["../x", "a/b", "has space", ".hidden", "x".repeat(241)]) expect(code(() => confine(bad, ["n.md"]))).toBe("invalid");
    expect(confine("-proj", ["n.md"]).startsWith(notesRoot())).toBe(true);
  });
  test("refuses a symlink in the way, whether to a folder or to a file", () => {
    const outside = join(notesRoot(), "..", "outside");
    mkdirSync(outside, { recursive: true });
    mkdirSync(notesRoot(), { recursive: true });
    symlinkSync(outside, join(notesRoot(), "-evil"));
    expect(code(() => confine("-evil", ["n.md"]))).toBe("invalid");
    expect(code(() => createNote({ project: "-evil", title: "x" }, new Date(T0)))).toBe("invalid");
    const n = createNote({ title: "real" }, new Date(T0));
    writeFileSync(join(outside, "secret.md"), "---\nid: secret01\n---\nx");
    symlinkSync(join(outside, "secret.md"), join(notesRoot(), "_global", "link.md"));
    expect(code(() => readNote({ project: "_global", file: "link.md" }))).toBe("invalid");
    expect(code(() => saveNote({ project: "_global", file: "link.md" }, { body: "pwn" }, { now: T0 }))).toBe("invalid");
    expect(readFileSync(join(outside, "secret.md"), "utf8")).toBe("---\nid: secret01\n---\nx");
    expect(readNote({ project: "_global", file: n.path }).title).toBe("real");
  });
});

describe("images", () => {
  test("a png is stored once under its hash and served back", () => {
    const id = stageNoteImage(PNG);
    const img = storeStaged(id, "-p");
    expect(img.ext).toBe("png");
    expect(img.sha).toBe(new Bun.CryptoHasher("sha256").update(PNG).digest("hex"));
    expect(img.url).toBe(`/api/notes/assets/${img.sha}?project=-p`);
    expect(existsSync(join(notesRoot(), ".staging", id))).toBe(false);
    const again = storeStaged(stageNoteImage(PNG), "-p");
    expect(again.sha).toBe(img.sha);
    expect(readdirSync(join(notesRoot(), "-p", "assets"))).toEqual([`${img.sha}.png`]);
    expect(assetPath("-p", img.sha)!.ext).toBe("png");
    expect(assetPath("-p", "0".repeat(64))).toBeNull();
    expect(assetPath("-p", "../x")).toBeNull();
  });
  test("over the size cap, empty, and a wrong type are refused", () => {
    expect(code(() => checkImage(new Uint8Array(NOTE_IMAGE_MAX_BYTES + 1)))).toBe("invalid");
    expect(code(() => checkImage(new Uint8Array(0)))).toBe("invalid");
    expect(code(() => stageNoteImage(new TextEncoder().encode("<svg onload=alert(1)>")))).toBe("invalid");
    const pdf = new TextEncoder().encode("%PDF-1.4 not an image");
    expect(code(() => checkImage(pdf))).toBe("invalid");
    expect(existsSync(join(notesRoot(), ".staging"))).toBe(false);
  });
  test("staged uploads the host never took are swept after an hour", () => {
    const id = stageNoteImage(PNG);
    expect(sweepStaging(Date.now())).toBe(0);
    expect(sweepStaging(Date.now() + STAGING_TTL_MS + 1000)).toBe(1);
    expect(existsSync(join(notesRoot(), ".staging", id))).toBe(false);
  });
  test("the host re-checks a staged file: a planted non-image is refused and removed; a bad id is refused", () => {
    const dir = join(notesRoot(), ".staging");
    mkdirSync(dir, { recursive: true });
    const id = crypto.randomUUID();
    writeFileSync(join(dir, id), "GIF is not what this is");
    expect(code(() => storeStaged(id))).toBe("invalid");
    expect(existsSync(join(dir, id))).toBe(false);
    expect(code(() => storeStaged("../../etc/passwd"))).toBe("invalid");
    expect(code(() => storeStaged(crypto.randomUUID()))).toBe("not_found");
  });
});

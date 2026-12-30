import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeNotesEditor } from "../scripts/build.ts";
import { buildNotesEditor, notesEditorHandler, NOTES_EDITOR_PREFIX } from "../src/server/notes.editor.assets.ts";

// test-only: a tiny stand-in for the bundle, written the way the build writes it for the compiled binary.
let dir: string;
let out: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cm-notes-editor-"));
  out = join(dir, "notes-editor");
  await writeNotesEditor(out, () => Promise.resolve(new Map([["notes.editor.entry.js", new Blob(["export const x = 1;"])], ["chunk-1a2b3c4d.js", new Blob(["export const y = 2;"])]])));
  mkdirSync(join(out, "sub"));
  writeFileSync(join(out, "sub", "inner.js.gz"), Bun.gzipSync("x"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const serve = (name: string, headers: Record<string, string> = {}) => notesEditorHandler(out)(new Request(`http://127.0.0.1${NOTES_EDITOR_PREFIX}${name}`, { headers }));

describe("notes editor bundle route", () => {
  test("the build writes every file only compressed", async () => {
    expect((await readdir(out)).filter((n) => n !== "sub").sort()).toEqual(["chunk-1a2b3c4d.js.br", "chunk-1a2b3c4d.js.gz", "notes.editor.entry.js.br", "notes.editor.entry.js.gz"]);
  });
  test("the entry is compressed and revalidates with its ETag, a hashed chunk is cached for a year", async () => {
    const entry = await serve("notes.editor.entry.js");
    expect([entry.status, entry.headers.get("cache-control"), await entry.text()]).toEqual([200, "no-cache", "export const x = 1;"]);
    const packed = await serve("notes.editor.entry.js", { "accept-encoding": "br" });
    expect(packed.headers.get("content-encoding")).toBe("br");
    expect((await serve("notes.editor.entry.js", { "accept-encoding": "br", "if-none-match": packed.headers.get("etag")! })).status).toBe(304);
    expect((await serve("chunk-1a2b3c4d.js")).headers.get("cache-control")).toContain("immutable");
  });
  test("unknown files, folders, stored copies and path tricks are 404", async () => {
    for (const name of ["nope.js", "sub/inner.js", "..%2Fsecret", ".hidden", "", "notes.editor.entry.js.br"]) expect((await serve(name)).status).toBe(404);
  });
});

describe("the editor bundle", () => {
  test("builds from node_modules into an entry and a stylesheet, with the markdown and table extensions inside", async () => {
    const files = await buildNotesEditor();
    expect([...files.keys()]).toContain("notes.editor.entry.js");
    expect([...files.keys()]).toContain("notes.editor.entry.css");
    const js = await files.get("notes.editor.entry.js")!.text();
    expect(js).toContain("createNotesEditor");
    expect(js.length).toBeGreaterThan(100_000);
    expect(js).toContain("insertText"); // the mic of a note puts the words in through this
    const css = await files.get("notes.editor.entry.css")!.text();
    expect(css).toContain("notes-prose");
    expect(css.match(/min-height:[^;}]+/g)).toEqual([expect.stringMatching(/var\(--note-min-h, ?40vh\)/)]); // the note says how much room it takes, on every screen
  });
  test("the dashboard's own bundle does not carry the editor library", async () => {
    // The page imports the editor by URL (lib/notes.load.ts) and only its types; no module of the page may import TipTap.
    const { readdirSync, readFileSync } = await import("node:fs");
    const web = join(import.meta.dir, "..", "src", "web");
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));
    const offenders = files(web).filter((f) => /\.tsx?$/.test(f) && !f.endsWith("notes.editor.entry.ts") && /from "@tiptap\//.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});

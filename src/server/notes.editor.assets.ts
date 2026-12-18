import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** URL prefix of the notes editor bundle; the Notes page loads `notes.editor.entry.js` and its stylesheet from here. */
export const NOTES_EDITOR_PREFIX = "/assets/notes/";
/** Folder the compiled binary embeds the prebuilt bundle under (scripts/build.ts passes it as `compile.assets`). */
export const NOTES_EMBED_DIR = "notes-editor";
/** The web track's editor entry; resolved at build time so the compiled binary never needs the source tree. */
export const NOTES_EDITOR_ENTRY = "../web/components/notes.editor.entry.ts";
// Flat file names only (an entry, `[name]-[hash]` chunks, its CSS); anything else is a 404, never a path lookup.
const SAFE_NAME = /^[\w-]+(\.[\w-]+)*$/;
const HASHED = /-[a-z0-9]{8}\./;
const ONE_YEAR_SECONDS = 31_536_000;

// A bundle of its own, like Monaco's (monaco.assets.ts): through the dashboard's HTML import, Bun would hoist the editor's CSS into
// the entry stylesheet of every page. From source it is built once per process, on first request; the compiled binary serves the
// copy scripts/build.ts built and embedded (it has no node_modules).
let built: Promise<Map<string, Blob>> | null = null;

/** Builds the editor (TipTap, its markdown and table extensions, the CSS) from node_modules: file name to content. */
export async function buildNotesEditor(entry = fileURLToPath(import.meta.resolve(NOTES_EDITOR_ENTRY))): Promise<Map<string, Blob>> {
  const r = await Bun.build({
    entrypoints: [entry], target: "browser", format: "esm", splitting: true, minify: true, publicPath: NOTES_EDITOR_PREFIX,
    naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]", asset: "[name]-[hash].[ext]" },
  });
  if (!r.success) throw new Error(`notes editor bundle: build of ${entry} failed (${r.logs.map((l) => l.message).join("; ")})`);
  return new Map(r.outputs.map((o) => [o.path.replace(/^\.\//, ""), o] as const));
}

async function bundleFile(name: string, dir: string | null): Promise<Blob | undefined> {
  if (dir) {
    const f = Bun.file(join(dir, name));
    return (await f.exists()) ? f : undefined;
  }
  built ??= buildNotesEditor().catch((e) => { built = null; throw e; });
  return (await built).get(name);
}

/** A handler serving the editor bundle under NOTES_EDITOR_PREFIX from `dir`, or (null) from an in-process build. */
export function notesEditorHandler(dir: string | null) {
  return async (req: Request): Promise<Response> => {
    const name = new URL(req.url).pathname.slice(NOTES_EDITOR_PREFIX.length);
    const file = SAFE_NAME.test(name) ? await bundleFile(name, dir) : undefined;
    if (!file) return new Response("Not found", { status: 404 });
    // Entry names are fixed, so revalidate; hashed chunks never change for a given build.
    return new Response(file, { headers: { "Content-Type": file.type, "Cache-Control": HASHED.test(name) ? `public, max-age=${ONE_YEAR_SECONDS}, immutable` : "no-cache" } });
  };
}

/** Serves the editor bundle: the embedded copy in the compiled binary, else built from node_modules. */
export const serveNotesEditor = notesEditorHandler(Bun.isStandaloneExecutable ? join(import.meta.dir, NOTES_EMBED_DIR) : null);

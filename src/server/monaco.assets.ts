import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** URL prefix of the Monaco bundle; the Workspace editor loads `workspace.monaco.js` and `editor.worker.js` from here. */
export const MONACO_PREFIX = "/assets/monaco/";
/** Folder the compiled binary embeds the prebuilt bundle under (scripts/build.ts passes it as `compile.assets`). */
export const MONACO_EMBED_DIR = "monaco";
/** The web track's Monaco entry; resolved at build time so the compiled binary never needs the source tree. */
export const MONACO_ENTRY = "../web/components/workspace.monaco.ts";
// Monaco's own licence files ship next to the bundle (MIT requires the notice; the third-party notices cover the bundled code).
const LICENSE_FILES = { "LICENSE.txt": "LICENSE", "ThirdPartyNotices.txt": "ThirdPartyNotices.txt" } as const;
// Bundle file names are flat: entries, `[name]-[hash]` chunks and assets. Anything else is a 404, never a path lookup.
const SAFE_NAME = /^[\w-]+(\.[\w-]+)*$/;
const HASHED = /-[a-z0-9]{8}\./;
const ONE_YEAR_SECONDS = 31_536_000;

// Built as its own bundle, not through the dashboard's HTML import: Bun hoists CSS of lazy chunks into the entry stylesheet,
// which would add Monaco's CSS to every page. From source it is built once per process, on first request; the compiled
// binary serves the copy scripts/build.ts built and embedded (no node_modules there). The worker is a build of its own:
// sharing chunks with the editor would make it load the DOM-side bundle.
let built: Promise<Map<string, Blob>> | null = null;

async function bundle(entry: string, splitting: boolean) {
  const r = await Bun.build({
    entrypoints: [entry], target: "browser", format: "esm", splitting, minify: true, publicPath: MONACO_PREFIX,
    naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]", asset: "[name]-[hash].[ext]" },
  });
  if (!r.success) throw new Error(`monaco bundle: build of ${entry} failed (${r.logs.map((l) => l.message).join("; ")})`);
  return r.outputs.map((o) => [o.path.replace(/^\.\//, ""), o] as const);
}

/** Builds the Monaco bundle (editor module, its CSS and font, the editor worker, the licences) from node_modules: file name to content. */
export async function buildMonaco(entry = fileURLToPath(import.meta.resolve(MONACO_ENTRY))): Promise<Map<string, Blob>> {
  // Resolved here, not at import: the compiled binary has no source tree or node_modules to resolve against.
  const worker = fileURLToPath(import.meta.resolve("monaco-editor/editor/editor.worker.js"));
  // The package's "exports" hide LICENSE, so the package folder is found from the worker: <pkg>/esm/vs/editor/editor.worker.js.
  const pkg = join(worker, "..", "..", "..", "..");
  const licences = Object.entries(LICENSE_FILES).map(([name, file]) => [name, Bun.file(join(pkg, file))] as const);
  return new Map<string, Blob>([...(await bundle(entry, true)), ...(await bundle(worker, false)), ...licences]);
}

/** One bundle file: from `dir` (the binary's embedded copy) when given, else from the in-process build. */
async function monacoFile(name: string, dir: string | null): Promise<Blob | undefined> {
  if (dir) {
    const f = Bun.file(join(dir, name));
    return (await f.exists()) ? f : undefined;
  }
  built ??= buildMonaco().catch((e) => { built = null; throw e; });
  return (await built).get(name);
}

/** A handler serving the Monaco bundle under MONACO_PREFIX from `dir`, or (null) from an in-process build. */
export function monacoHandler(dir: string | null) {
  return async (req: Request): Promise<Response> => {
    const name = new URL(req.url).pathname.slice(MONACO_PREFIX.length);
    const file = SAFE_NAME.test(name) ? await monacoFile(name, dir) : undefined;
    if (!file) return new Response("Not found", { status: 404 });
    // Entry names are fixed (no hash), so revalidate; hashed chunks and assets never change for a given build.
    return new Response(file, { headers: { "Content-Type": file.type, "Cache-Control": HASHED.test(name) ? `public, max-age=${ONE_YEAR_SECONDS}, immutable` : "no-cache" } });
  };
}

/** Serves the Monaco bundle: the embedded copy in the compiled binary, else built from node_modules. */
// SPIKE: do not merge: also serve the copy next to the bundle (split channel) when it exists.
const embedded = join(import.meta.dir, MONACO_EMBED_DIR);
export const serveMonaco = monacoHandler(Bun.isStandaloneExecutable || existsSync(embedded) ? embedded : null);

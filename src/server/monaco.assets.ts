import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { embeddedFiles, sourceFiles } from "./app.assets.ts";
import { libraryHandler } from "./library.assets.ts";

/** URL prefix of the Monaco bundle; the Workspace editor loads `workspace.monaco.js` and `editor.worker.js` from here. */
export const MONACO_PREFIX = "/assets/monaco/";
/** Folder the compiled binary embeds the prebuilt bundle under (scripts/build.ts passes it as `compile.assets`). */
export const MONACO_EMBED_DIR = "monaco";
/** The web track's Monaco entry; resolved at build time so the compiled binary never needs the source tree. */
export const MONACO_ENTRY = "../web/components/workspace.monaco.ts";
// Monaco's own licence files ship next to the bundle (MIT requires the notice; the third-party notices cover the bundled code).
const LICENSE_FILES = { "LICENSE.txt": "LICENSE", "ThirdPartyNotices.txt": "ThirdPartyNotices.txt" } as const;

// Built as its own bundle, not through the dashboard's HTML import: Bun hoists CSS of lazy chunks into the entry stylesheet,
// which would add Monaco's CSS to every page. From source it is built once per process, on first request; the compiled
// binary serves the copy scripts/build.ts built and embedded (no node_modules there). The worker is a build of its own:
// sharing chunks with the editor would make it load the DOM-side bundle.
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

const fromSource = sourceFiles(() => buildMonaco());

/** A handler serving the Monaco bundle under MONACO_PREFIX from `dir` (the packed copy), or (null) from an in-process build. */
export function monacoHandler(dir: string | null) {
  return libraryHandler(MONACO_PREFIX, (dir ? embeddedFiles(dir) : fromSource).read);
}

/** Serves the Monaco bundle: the embedded copy in the compiled binary, else built from node_modules. */
export const serveMonaco = monacoHandler(Bun.isStandaloneExecutable ? join(import.meta.dir, MONACO_EMBED_DIR) : null);

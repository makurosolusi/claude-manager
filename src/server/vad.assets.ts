import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VAD_FILES, VAD_PREFIX } from "../web/lib/vad.silero.ts";

export { VAD_PREFIX };

// The neural voice-activity detector's files (T-886, src/web/lib/vad.silero.ts): onnxruntime-web's wasm-only build and its WebAssembly
// binary, and the Silero VAD v5 model. Served by the dashboard, never a CDN: from node_modules when run from source, from the copy
// scripts/build.ts embeds in the compiled binary (it has no node_modules). Only these three names exist; anything else is a 404.

/** Folder the compiled binary embeds the files under (scripts/build.ts passes it as `compile.assets`). */
export const VAD_EMBED_DIR = "vad";
const TYPES: Record<string, string> = { mjs: "text/javascript; charset=utf-8", wasm: "application/wasm", onnx: "application/octet-stream" };

/** Each served file name and where it is in node_modules; resolved on call (the compiled binary has no node_modules). */
export function vadSources(): Map<string, string> {
  const ort = dirname(fileURLToPath(import.meta.resolve("onnxruntime-web/wasm"))); // <pkg>/dist
  const model = dirname(fileURLToPath(import.meta.resolve("@ricky0123/vad-web"))); // <pkg>/dist
  return new Map([[VAD_FILES.ort, join(ort, VAD_FILES.ort)], [VAD_FILES.wasm, join(ort, VAD_FILES.wasm)], [VAD_FILES.model, join(model, VAD_FILES.model)]]);
}

const NAMES = new Set<string>(Object.values(VAD_FILES));

/** A handler serving the files under VAD_PREFIX from `dir`, or (null) from node_modules. Revalidated by date: they change only with an
 *  upgrade, and the .wasm is large. */
export function vadHandler(dir: string | null) {
  let sources: Map<string, string> | null = null;
  return async (req: Request): Promise<Response> => {
    const name = new URL(req.url).pathname.slice(VAD_PREFIX.length);
    if (!NAMES.has(name)) return new Response("Not found", { status: 404 });
    const path = dir ? join(dir, name) : (sources ??= vadSources()).get(name)!;
    const file = Bun.file(path);
    if (!(await file.exists())) return new Response("Not found", { status: 404 });
    const modified = new Date(Math.floor(file.lastModified / 1000) * 1000);
    const headers = { "Content-Type": TYPES[name.split(".").pop()!]!, "Cache-Control": "no-cache", "Last-Modified": modified.toUTCString(), "X-Content-Type-Options": "nosniff" };
    const since = Date.parse(req.headers.get("if-modified-since") ?? "");
    if (since >= modified.getTime()) return new Response(null, { status: 304, headers });
    return new Response(file, { headers });
  };
}

/** Serves the files: the embedded copy in the compiled binary, else from node_modules. */
export const serveVad = vadHandler(Bun.isStandaloneExecutable ? join(import.meta.dir, VAD_EMBED_DIR) : null);

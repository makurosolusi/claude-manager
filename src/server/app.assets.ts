import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";

// The dashboard's own page, script and style, bundled and compressed by us (docs/plans/fast-dashboard.md D4, F7). Bun's HTML import
// sends them uncompressed. From source they are built once per process, on first request; the compiled binary serves the .br and
// .gz copies scripts/build.ts made and embedded.

/** URL prefix of the hashed script, style and asset files. */
export const APP_PREFIX = "/assets/app/";
/** Folder the compiled binary embeds them under. */
export const APP_EMBED_DIR = "app-shell";
export const APP_PAGE = "index.html";
// Resolved at run time, so the compiled binary bundles neither the web sources nor the Tailwind compiler through this file.
const APP_ENTRY = "../web/index.html";
const TAILWIND_PLUGIN = "../../scripts/tailwind.plugin.ts";
// A flat hashed name (`chunk-1a2b3c4d.js`); anything else is a 404, never a path lookup.
const HASHED = /^[\w-]+(\.[\w-]+)*-[a-z0-9]{8}\.\w+$/;
const ONE_YEAR_SECONDS = 31_536_000;
/** From source a developer waits for the first load, so brotli trades a little size for time there. */
const SOURCE_BROTLI_QUALITY = 5;

export type Encoding = "br" | "gzip";
export const SUFFIX: Record<Encoding, string> = { br: ".br", gzip: ".gz" };

export interface AppFiles {
  page(): Promise<string>;
  /** `name` in the given encoding (none = plain); undefined for a file this build doesn't have. */
  read(name: string, encoding: Encoding | undefined): Promise<Uint8Array<ArrayBuffer> | undefined>;
}

export function compress(bytes: Uint8Array<ArrayBuffer>, encoding: Encoding, brotliQuality = constants.BROTLI_MAX_QUALITY): Uint8Array<ArrayBuffer> {
  if (encoding === "gzip") return Bun.gzipSync(bytes);
  return new Uint8Array(brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: brotliQuality } }));
}

/** Bundles the dashboard from the sources: file name to content, the page under APP_PAGE. */
export async function buildApp(): Promise<Map<string, Blob>> {
  const { default: tailwind } = (await import(fileURLToPath(import.meta.resolve(TAILWIND_PLUGIN)))) as { default: Bun.BunPlugin };
  const entry = fileURLToPath(import.meta.resolve(APP_ENTRY));
  const r = await Bun.build({
    entrypoints: [entry], target: "browser", plugins: [tailwind], splitting: true, minify: true, publicPath: APP_PREFIX,
    minChunkSize: 16_384, define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // Tailwind looks for class names under `root`, else the current folder: a run from source may start anywhere.
    root: fileURLToPath(new URL("../..", import.meta.url)),
  });
  if (!r.success) throw new Error(`dashboard bundle: build of ${entry} failed (${r.logs.map((l) => l.message).join("; ")})`);
  const files = new Map(r.outputs.map((o) => [basename(o.path), o] as const));
  const odd = [...files.keys()].filter((name) => name !== APP_PAGE && !HASHED.test(name));
  if (odd.length) throw new Error(`dashboard bundle: build of ${entry} made files that would not be served: ${odd.join(", ")}`);
  return files;
}

/** The files scripts/build.ts wrote to `dir`: the dashboard's page as it is, everything else only compressed. */
export function embeddedFiles(dir: string): AppFiles {
  const bytes = async (name: string) => {
    const file = Bun.file(join(dir, name));
    return (await file.exists()) ? file.bytes() : undefined;
  };
  return {
    page: () => Bun.file(join(dir, APP_PAGE)).text(),
    async read(name, encoding) {
      if (encoding) return bytes(name + SUFFIX[encoding]);
      const gz = await bytes(name + SUFFIX.gzip); // a client that takes no encoding is rare: unpacked for it, not stored twice
      return gz && Bun.gunzipSync(gz);
    },
  };
}

/** A bundle built in this process, each file compressed once, when first asked for. */
export function sourceFiles(build: () => Promise<Map<string, Blob>> = buildApp): AppFiles {
  let built: Promise<Map<string, Blob>> | undefined;
  const all = () => (built ??= build().catch((err) => { built = undefined; throw err; }));
  const packed = new Map<string, Uint8Array<ArrayBuffer>>();
  return {
    async page() {
      const page = (await all()).get(APP_PAGE);
      if (!page) throw new Error(`dashboard bundle: the build made no ${APP_PAGE}`);
      return page.text();
    },
    async read(name, encoding) {
      const blob = (await all()).get(name);
      if (!blob) return undefined;
      if (!encoding) return new Uint8Array(await blob.arrayBuffer());
      const key = name + SUFFIX[encoding];
      let out = packed.get(key);
      if (!out) packed.set(key, (out = compress(new Uint8Array(await blob.arrayBuffer()), encoding, SOURCE_BROTLI_QUALITY)));
      return out;
    },
  };
}

/** br if the client offers it, else gzip, else plain; q=0 is a refusal. */
export function pickEncoding(header: string | null): Encoding | undefined {
  const offered = (header ?? "").split(",").flatMap((part) => {
    const [name, ...params] = part.split(";").map((s) => s.trim().toLowerCase());
    return params.some((p) => /^q=0(\.0*)?$/.test(p)) ? [] : [name];
  });
  return offered.includes("br") ? "br" : offered.includes("gzip") ? "gzip" : undefined;
}

/** The handler for APP_PREFIX. Public, like any program file: these hold no data of the owner. */
export function appHandler(files: AppFiles) {
  return async (req: Request): Promise<Response> => {
    const name = new URL(req.url).pathname.slice(APP_PREFIX.length);
    const encoding = pickEncoding(req.headers.get("accept-encoding"));
    const body = HASHED.test(name) ? await files.read(name, encoding) : undefined;
    if (!body) return new Response("Not found", { status: 404 });
    // The name carries the content's hash, so name and encoding identify the bytes.
    const etag = `"${name}${encoding ? SUFFIX[encoding] : ""}"`;
    const headers = new Headers({ "cache-control": `public, max-age=${ONE_YEAR_SECONDS}, immutable`, vary: "Accept-Encoding", etag });
    if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    headers.set("content-type", Bun.file(name).type);
    if (encoding) headers.set("content-encoding", encoding);
    return new Response(body, { headers });
  };
}

const files = Bun.isStandaloneExecutable ? embeddedFiles(join(import.meta.dir, APP_EMBED_DIR)) : sourceFiles();
export const appPage = (): Promise<string> => files.page();
export const serveApp = appHandler(files);

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { writeApp } from "../scripts/build.ts";
import { APP_PAGE, APP_PREFIX, appHandler, buildApp, embeddedFiles, sourceFiles, type AppFiles } from "../src/server/app.assets.ts";

const SCRIPT = "chunk-1a2b3c4d.js";
const BODY = "const answer = 42;\n".repeat(500);
const PAGE = "<!doctype html><title>test-only page</title>";
const fake = () => Promise.resolve(new Map<string, Blob>([[APP_PAGE, new Blob([PAGE])], [SCRIPT, new Blob([BODY])]]));
const plain = (bytes: Uint8Array<ArrayBuffer>, encoding: string | null) =>
  new TextDecoder().decode(encoding === "br" ? brotliDecompressSync(bytes) : encoding === "gzip" ? Bun.gunzipSync(bytes) : bytes);

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cm-app-"));
  await writeApp(join(dir, "app-shell"), fake);
  await Bun.write(join(dir, "outside-1a2b3c4d.js"), "outside");
});
afterAll(() => rm(dir, { recursive: true, force: true }));

test("the build writes the page as it is and every other file only compressed", async () => {
  expect((await readdir(join(dir, "app-shell"))).sort()).toEqual([`${SCRIPT}.br`, `${SCRIPT}.gz`, APP_PAGE]);
});

describe.each([
  ["embedded in the binary", (): AppFiles => embeddedFiles(join(dir, "app-shell"))],
  ["built from source", (): AppFiles => sourceFiles(fake)],
])("the dashboard's files, %s", (_, files) => {
  // A real server, so HEAD and the headers are what a browser gets. `decompress: false` keeps the bytes as sent.
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => void (server = Bun.serve({ port: 0, hostname: "127.0.0.1", development: false, routes: { [`${APP_PREFIX}*`]: appHandler(files()) }, fetch: () => new Response("gate", { status: 401 }) })));
  afterAll(() => server.stop(true));
  const load = (name: string, accept = "identity", init: { method?: string; headers?: Record<string, string> } = {}) =>
    fetch(`http://127.0.0.1:${server.port}${APP_PREFIX}${name}`, { method: init.method, headers: { "accept-encoding": accept, ...init.headers }, decompress: false });

  test("br if offered, else gzip, else plain, kept for good", async () => {
    for (const [accept, encoding] of [["gzip, deflate, br", "br"], ["gzip", "gzip"], ["br;q=0, gzip", "gzip"], ["identity", null]] as const) {
      const res = await load(SCRIPT, accept);
      expect([res.status, res.headers.get("content-encoding"), res.headers.get("vary"), res.headers.get("cache-control")]).toEqual([200, encoding, "Accept-Encoding", "public, max-age=31536000, immutable"]);
      expect(res.headers.get("content-type")).toContain("javascript");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(res.headers.get("content-length")).toBe(String(bytes.length));
      if (encoding) expect(bytes.length).toBeLessThan(BODY.length);
      expect(plain(bytes, encoding)).toBe(BODY);
    }
  });

  test("HEAD has the headers without the body; a matching ETag answers 304, another encoding's does not", async () => {
    const get = await load(SCRIPT, "br");
    const size = (await get.arrayBuffer()).byteLength;
    const head = await load(SCRIPT, "br", { method: "HEAD" });
    expect([head.status, head.headers.get("content-encoding"), head.headers.get("content-length"), (await head.arrayBuffer()).byteLength]).toEqual([200, "br", String(size), 0]);
    const etag = get.headers.get("etag")!;
    const same = await load(SCRIPT, "br", { headers: { "if-none-match": etag } });
    expect([same.status, same.headers.get("vary"), (await same.arrayBuffer()).byteLength]).toEqual([304, "Accept-Encoding", 0]);
    expect((await load(SCRIPT, "gzip", { headers: { "if-none-match": etag } })).status).toBe(200);
  });

  test("unknown names, the page, the stored copies and paths out of the folder are 404 and never cached", async () => {
    const handler = appHandler(files());
    for (const name of ["chunk-00000000.js", APP_PAGE, `${SCRIPT}.br`, "..%2foutside-1a2b3c4d.js", "..%5coutside-1a2b3c4d.js", "a/chunk-1a2b3c4d.js", ""]) {
      const res = await handler(new Request(`http://x${APP_PREFIX}${name}`, { headers: { "accept-encoding": "br" } }));
      expect({ name, status: res.status, cache: res.headers.get("cache-control") }).toEqual({ name, status: 404, cache: null });
    }
    expect(await files().page()).toBe(PAGE);
  });
});

test("a failed source build is tried again on the next request", async () => {
  let calls = 0;
  const files = sourceFiles(() => (++calls === 1 ? Promise.reject(new Error("test-only build failure")) : fake()));
  expect(files.page()).rejects.toThrow("test-only build failure");
  await Bun.sleep(0);
  expect(await files.page()).toBe(PAGE);
});

test("the real bundle has hashed files, absolute URLs, one stylesheet and the page's own classes, from any folder", async () => {
  const before = process.cwd();
  process.chdir(dir); // `claude-manager` from source is run from the owner's own folders
  let files: Map<string, Blob>;
  try {
    files = await buildApp();
  } finally {
    process.chdir(before);
  }
  const assets = [...files.keys()].filter((n) => n !== APP_PAGE);
  const html = await files.get(APP_PAGE)!.text();
  const css = assets.filter((n) => n.endsWith(".css") && html.includes(APP_PREFIX + n));
  expect(css).toHaveLength(1);
  const sheet = await files.get(css[0]!)!.text();
  expect(sheet).toContain(".min-h-screen"); // used by src/web/app.tsx
  // Nothing loads a lazy page's stylesheet, so the linked one must already have every class it styles.
  const classes = async (name: string) => (await files.get(name)!.text()).match(/\.[a-zA-Z][\w-]*(?=[^{}]*\{)/g) ?? [];
  for (const other of assets.filter((n) => n.endsWith(".css") && n !== css[0])) {
    expect({ other, missing: (await classes(other)).filter((c) => !sheet.includes(c)) }).toEqual({ other, missing: [] });
  }
  const linked = [...html.matchAll(/<(?:script|link)\b[^>]*?(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
  expect(linked.filter((u) => !u.startsWith(APP_PREFIX) || !assets.includes(u.slice(APP_PREFIX.length)))).toEqual([]);
  expect(linked.some((u) => u.endsWith(".js"))).toBe(true);
  expect(linked).toContain(APP_PREFIX + css[0]);
}, 60_000);

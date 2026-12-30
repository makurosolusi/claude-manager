import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { writeMonaco } from "../scripts/build.ts";
import { sourceFiles } from "../src/server/app.assets.ts";
import { libraryHandler } from "../src/server/library.assets.ts";
import { buildMonaco, monacoHandler, MONACO_PREFIX } from "../src/server/monaco.assets.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { BASE, PORT, RW } from "./claude.fixture.ts";

// test-only: a tiny stand-in for the bundle, written the way the build writes it for the compiled binary.
const ENTRY = "export const x = 1;\n".repeat(200);
const FILES: Record<string, string> = {
  "workspace.monaco.js": ENTRY,
  "workspace.monaco.css": ".a{color:red}",
  "editor.worker.js": "self.onmessage = null;",
  "chunk-1a2b3c4d.js": "export const y = 2;\n".repeat(200),
  "codicon-1a2b3c4d.ttf": "not really a font",
  "LICENSE.txt": "MIT License",
  "ThirdPartyNotices.txt": "notices",
};
const fake = (files: Record<string, string> = FILES) => () => Promise.resolve(new Map(Object.entries(files).map(([name, text]) => [name, new Blob([text])] as const)));

let root: string;
let dir: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "cm-monaco-"));
  dir = join(root, "monaco");
  await writeMonaco(dir, fake());
  await mkdir(join(dir, "sub"));
  for (const name of ["sub/inner.js", ".hidden"]) for (const suffix of [".br", ".gz"]) await Bun.write(join(dir, name + suffix), Bun.gzipSync("x"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Handler = ReturnType<typeof monacoHandler>;
const ask = (handler: Handler, name: string, headers: Record<string, string> = {}) => handler(new Request(`${BASE}${MONACO_PREFIX}${name}`, { headers }));
const unpacked = async (res: Response) => {
  const bytes = new Uint8Array(await res.arrayBuffer());
  const encoding = res.headers.get("content-encoding");
  return new TextDecoder().decode(encoding === "br" ? brotliDecompressSync(bytes) : encoding === "gzip" ? Bun.gunzipSync(bytes) : bytes);
};

test("the build writes every file only compressed", async () => {
  const written = (await readdir(dir)).filter((n) => n !== "sub" && !n.startsWith(".")).sort();
  expect(written).toEqual(Object.keys(FILES).flatMap((n) => [`${n}.br`, `${n}.gz`]).sort());
});

describe.each([
  ["embedded in the binary", (): Handler => monacoHandler(dir)],
  ["built from source", (): Handler => libraryHandler(MONACO_PREFIX, sourceFiles(fake()).read)],
])("Monaco's files, %s", (_, handler) => {
  test("br if offered, else gzip with its own ETag, else the plain bytes", async () => {
    const etags: string[] = [];
    for (const [accept, encoding] of [["gzip, br", "br"], ["gzip", "gzip"], ["br;q=0, gzip;q=0", null], [null, null]] as const) {
      const res = await ask(handler(), "workspace.monaco.js", accept ? { "accept-encoding": accept } : {});
      expect([res.status, res.headers.get("content-encoding"), res.headers.get("vary"), res.headers.get("cache-control")]).toEqual([200, encoding, "Accept-Encoding", "no-cache"]);
      etags.push(res.headers.get("etag")!);
      expect(await unpacked(res)).toBe(ENTRY);
    }
    expect(etags[0]).toMatch(/^"[0-9a-f]+\.br"$/);
    expect(etags[1]).toMatch(/^"[0-9a-f]+\.gz"$/);
    expect(new Set(etags).size).toBe(3);
  });

  test("If-None-Match answers 304 as HTTP compares: weakly, in a list, or *", async () => {
    const h = handler();
    const etag = (await ask(h, "workspace.monaco.js", { "accept-encoding": "br" })).headers.get("etag")!;
    for (const header of [etag, `W/${etag}`, `"other", W/${etag}`, "*"]) {
      const res = await ask(h, "workspace.monaco.js", { "accept-encoding": "br", "if-none-match": header });
      expect([header, res.status, res.headers.get("etag"), res.headers.get("vary"), res.headers.get("cache-control"), await res.text()]).toEqual([header, 304, etag, "Accept-Encoding", "no-cache", ""]);
    }
    for (const [accept, header] of [["br", '"other"'], ["gzip", etag]] as const) {
      expect((await ask(h, "workspace.monaco.js", { "accept-encoding": accept, "if-none-match": header })).status).toBe(200);
    }
  });

  test("a hashed chunk is kept for a year and compressed", async () => {
    const res = await ask(handler(), "chunk-1a2b3c4d.js", { "accept-encoding": "br" });
    expect([res.headers.get("cache-control"), res.headers.get("content-encoding"), res.headers.get("vary")]).toEqual(["public, max-age=31536000, immutable", "br", "Accept-Encoding"]);
    expect(await unpacked(res)).toBe(FILES["chunk-1a2b3c4d.js"]!);
  });

  test("the content type comes from the name, for the worker, the stylesheet, the font and the licences too", async () => {
    for (const [name, type] of [["editor.worker.js", "javascript"], ["workspace.monaco.css", "text/css"], ["codicon-1a2b3c4d.ttf", "font/ttf"], ["LICENSE.txt", "text/plain"], ["ThirdPartyNotices.txt", "text/plain"]] as const) {
      const res = await ask(handler(), name, { "accept-encoding": "br" });
      expect([name, res.headers.get("content-type")]).toEqual([name, expect.stringContaining(type)]);
      expect(await unpacked(res)).toBe(FILES[name]!);
    }
  });

  test("unsafe, unknown and stored names are 404, never a path lookup", async () => {
    const h = handler();
    for (const name of ["..%2Fx", "..%2F..%2Fetc%2Fpasswd", "../x", "sub/inner.js", ".hidden", "%2e%2e/x", "a b.js", "", "missing.js", "x.js%00", "workspace.monaco.js.br", "workspace.monaco.js.gz"]) {
      for (const accept of ["br", "gzip", "identity"]) {
        expect([name, accept, (await ask(h, name, { "accept-encoding": accept, "if-none-match": "*" })).status]).toEqual([name, accept, 404]);
      }
    }
  });
});

test("a new version's content under the same name never answers 304 to the old ETag", async () => {
  const old = (await ask(monacoHandler(dir), "workspace.monaco.js", { "accept-encoding": "br" })).headers.get("etag")!;
  const next = join(root, "next");
  await writeMonaco(next, fake({ "workspace.monaco.js": "export const x = 2;" }));
  const res = await ask(monacoHandler(next), "workspace.monaco.js", { "accept-encoding": "br", "if-none-match": old });
  expect([res.status, await unpacked(res)]).toEqual([200, "export const x = 2;"]);
  expect(res.headers.get("etag")).not.toBe(old);
});

test("two first requests at once are both right and build once", async () => {
  let calls = 0;
  const h = libraryHandler(MONACO_PREFIX, sourceFiles(() => (calls++, fake()())).read);
  const both = await Promise.all([ask(h, "workspace.monaco.js", { "accept-encoding": "br" }), ask(h, "workspace.monaco.js", { "accept-encoding": "br" })]);
  expect([...(await Promise.all(both.map(unpacked))), calls]).toEqual([ENTRY, ENTRY, 1]);
});

test("a failed build reaches the caller and the next request tries again", async () => {
  let tries = 0;
  const h = libraryHandler(MONACO_PREFIX, sourceFiles(() => (++tries === 1 ? Promise.reject(new Error("test-only build failure")) : fake()())).read);
  await expect(ask(h, "workspace.monaco.js")).rejects.toThrow("test-only build failure");
  expect(await (await ask(h, "workspace.monaco.js")).text()).toBe(ENTRY);
});

describe("dashboard route", () => {
  test("a foreign Host is 403; a local one gets the real bundle built from node_modules, including LICENSE.txt", async () => {
    const evil = handleRequest(new Request(`${BASE}/assets/monaco/LICENSE.txt`, { headers: { host: "evil.example:5761" } }), undefined as never, PORT, undefined, RW);
    expect(((await evil) as Response).status).toBe(403);
    const lic = (await handleRequest(new Request(`${BASE}/assets/monaco/LICENSE.txt`), undefined as never, PORT, undefined, RW)) as Response;
    expect(lic.status).toBe(200);
    expect(lic.headers.get("content-type")).toContain("text/plain");
    expect(await lic.text()).toContain("MIT License");
    const worker = (await handleRequest(new Request(`${BASE}/assets/monaco/editor.worker.js`), undefined as never, PORT, undefined, RW)) as Response;
    expect(worker.status).toBe(200);
    expect(worker.headers.get("content-type")).toContain("javascript");
    const font = [...(await buildMonaco()).keys()].find((name) => name.endsWith(".ttf"))!;
    const packed = (await handleRequest(new Request(`${BASE}/assets/monaco/${font}`, { headers: { "accept-encoding": "br" } }), undefined as never, PORT, undefined, RW)) as Response;
    expect([packed.status, packed.headers.get("content-type"), packed.headers.get("content-encoding")]).toEqual([200, "font/ttf", "br"]);
  }, 60_000);
});

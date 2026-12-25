// F0 (docs/plans/fast-dashboard.md): proof that our own compressed bundle (F7) can work. F7 replaces this file.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import tailwind from "../scripts/tailwind.plugin.ts";

const PREFIX = "/assets/app/";
const build = () =>
  Bun.build({
    entrypoints: [join(import.meta.dir, "../src/web/index.html")], target: "browser", plugins: [tailwind], splitting: true, minify: true,
    publicPath: PREFIX, metafile: true, define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });

let dir: string;
beforeAll(async () => (dir = await mkdtemp(join(tmpdir(), "cm-app-proof-"))));
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("our own dashboard bundle", () => {
  let built: Awaited<ReturnType<typeof build>>;
  beforeAll(async () => (built = await build()), 60_000);

  test("(a) hashed files, absolute URLs and one stylesheet", async () => {
    expect(built.success).toBe(true);
    const names = built.outputs.map((o) => o.path.replace(/^\.\//, ""));
    const assets = names.filter((n) => n !== "index.html");
    expect(assets.filter((n) => !/-[a-z0-9]{8}\.\w+$/.test(n))).toEqual([]);
    expect(assets.filter((n) => n.endsWith(".css"))).toHaveLength(1);
    const html = await built.outputs[names.indexOf("index.html")]!.text();
    const linked = [...html.matchAll(/<(?:script|link)\b[^>]*?(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
    expect(linked.filter((u) => !u.startsWith(PREFIX))).toEqual([]);
    expect(linked.map((u) => u.slice(PREFIX.length)).sort()).toEqual(expect.arrayContaining(assets.filter((n) => n.endsWith(".css"))));
    expect(linked.filter((u) => u.endsWith(".js")).length).toBeGreaterThan(0);
    for (const url of linked) expect(assets).toContain(url.slice(PREFIX.length));
  });

  test("(d) the metafile lists the largest modules", () => {
    const sizes = new Map<string, number>();
    for (const out of Object.values(built.metafile!.outputs)) {
      for (const [name, input] of Object.entries(out.inputs)) sizes.set(name, (sizes.get(name) ?? 0) + input.bytesInOutput);
    }
    const top = [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 30);
    console.log(top.map(([name, bytes]) => `${bytes}\t${name}`).join("\n"));
    console.log(built.outputs.map((o) => `${o.size}\t${o.path}`).join("\n"));
    expect(top).toHaveLength(30);
    expect(top[0]![1]).toBeGreaterThan(0);
  });
});

const BODY = "const answer = 42;\n".repeat(500);

test("(b) a compiled binary reads an embedded folder holding .br and .gz", async () => {
  const assets = join(dir, "app-shell");
  await mkdir(assets);
  await Bun.write(join(assets, "a.js.br"), brotliCompressSync(BODY));
  await Bun.write(join(assets, "a.js.gz"), Bun.gzipSync(BODY));
  const entry = join(dir, "read.ts");
  await Bun.write(entry, `import { join } from "node:path";
const read = (n: string) => Bun.file(join(import.meta.dir, "app-shell", n)).bytes().then((b) => Buffer.from(b).toString("base64"));
console.log(JSON.stringify([await read("a.js.br"), await read("a.js.gz")]));`);
  const outfile = join(dir, process.platform === "win32" ? "read.exe" : "read");
  const r = await Bun.build({ entrypoints: [entry], compile: { outfile, assets: [assets], autoloadDotenv: false, autoloadBunfig: false } });
  expect(r.success).toBe(true);
  await rm(assets, { recursive: true }); // only the embedded copy is left
  const run = Bun.spawnSync([outfile], { cwd: dir });
  expect({ code: run.exitCode, err: run.stderr.toString() }).toEqual({ code: 0, err: "" });
  const [br, gz] = (JSON.parse(run.stdout.toString()) as string[]).map((s) => Buffer.from(s, "base64"));
  expect(brotliDecompressSync(br!).toString()).toBe(BODY);
  expect(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(gz!)))).toBe(BODY);
}, 60_000);

test("(c) an answer with our own content-encoding arrives unchanged", async () => {
  const stored = { br: brotliCompressSync(BODY), gzip: Buffer.from(Bun.gzipSync(BODY)) };
  const file = join(dir, "c.js.br");
  await Bun.write(file, stored.br);
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1", development: false,
    fetch: (req) => {
      const gz = new URL(req.url).pathname === "/gzip";
      return new Response(gz ? stored.gzip : Bun.file(file), { headers: { "content-encoding": gz ? "gzip" : "br", "content-type": "text/javascript" } });
    },
  });
  // node:http, so nothing decodes the answer on the way.
  const load = (path: string) =>
    new Promise<{ encoding?: string; length?: string; body: Buffer }>((resolve, reject) => {
      get({ host: "127.0.0.1", port: server.port, path, headers: { "accept-encoding": "gzip, br" } }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (c: Buffer) => parts.push(c)).on("end", () => resolve({ encoding: res.headers["content-encoding"], length: res.headers["content-length"], body: Buffer.concat(parts) }));
      }).on("error", reject);
    });
  try {
    for (const [path, encoding] of [["/br", "br"], ["/gzip", "gzip"]] as const) {
      expect(await load(path)).toEqual({ encoding, length: String(stored[encoding].length), body: stored[encoding] });
    }
  } finally {
    await server.stop(true);
  }
});

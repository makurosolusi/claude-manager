import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { markActor } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { filesServeModule, makeFilesServeModule } from "../src/server/files.serve.api.ts";
import type { Root } from "../src/server/files.serve.roots.ts";
import { parseRange, TEXT_INLINE_MAX } from "../src/server/files.serve.ts";
import { shotsDir } from "../src/browser/browser.paths.ts";
import { BASE, makeProject, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const HEADERS = { "x-cm-token": TOKEN, "sec-fetch-site": "same-origin" };
const PDF = "%PDF-1.4 test-only";

/** A project folder, a sibling that shares its name prefix, a folder outside, and a module that serves the project only. */
function rig() {
  const proj = join(realpathSync(ctx.home), "proj");
  const evil = `${proj}-evil`; // same prefix, not inside
  const outside = join(realpathSync(ctx.home), "outside");
  for (const d of [proj, evil, outside]) mkdirSync(d, { recursive: true });
  writeFileSync(join(proj, "a.txt"), "hello world");
  writeFileSync(join(proj, "doc.pdf"), PDF);
  writeFileSync(join(proj, "page.html"), "<script>alert(1)</script>");
  writeFileSync(join(proj, "pic.svg"), "<svg onload=alert(1)/>");
  writeFileSync(join(proj, "blob.bin"), "xyz");
  writeFileSync(join(evil, "secret.txt"), "no");
  writeFileSync(join(outside, "secret.txt"), "no");
  symlinkSync(outside, join(proj, "link-out"));
  symlinkSync(join(outside, "secret.txt"), join(proj, "file-link-out.txt"));
  mkdirSync(join(proj, "Library", "Containers", "app"), { recursive: true });
  writeFileSync(join(proj, "Library", "Containers", "app", "x.txt"), "no");
  const roots: Root[] = [{ raw: join(ctx.home, "proj"), real: proj, project: true }]; // raw as configured (HOME may be a symlinked path), real as the disk names it
  return { proj, evil, outside, mod: makeFilesServeModule(async () => roots) };
}

const urlOf = (path: string, kind = "serve") => new URL(`${BASE}/api/files/${kind}?${new URLSearchParams({ path })}`);
const call = async (mod = filesServeModule, path = "", init: { headers?: Record<string, string>; session?: typeof RW; method?: string; agent?: boolean } = {}) => {
  const url = urlOf(path);
  const req = new Request(url, { method: init.method ?? "GET", headers: init.headers ?? HEADERS });
  if (init.agent) markActor(req, "manager:abcdef123456");
  const res = init.method === "HEAD" ? await mod.write(req, undefined as never, url.pathname, init.session ?? RW, PORT) : await mod.read(undefined as never, url, req, init.session ?? RW, PORT);
  return res!;
};

describe("what is served", () => {
  test("a file inside the folder: 200, bytes, headers", async () => {
    const { proj, mod } = rig();
    const res = await call(mod, join(proj, "a.txt"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello world");
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("content-disposition")).toStartWith("inline;");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe("11");
  });

  test("a ~/ path resolves against HOME", async () => {
    const { mod, proj } = rig();
    const res = await call(mod, `~/${proj.slice(realpathSync(ctx.home).length + 1)}/a.txt`);
    expect(res.status).toBe(200);
  });

  test("pdf is inline, html and svg and unknown types are attachments", async () => {
    const { proj, mod } = rig();
    expect((await call(mod, join(proj, "doc.pdf"))).headers.get("content-disposition")).toStartWith("inline;");
    for (const name of ["page.html", "pic.svg", "blob.bin"]) {
      const res = await call(mod, join(proj, name));
      expect(res.headers.get("content-disposition")).toStartWith("attachment;");
      expect(res.headers.get("content-type")).toBe("application/octet-stream");
      expect(res.headers.get("content-security-policy")).toContain("sandbox");
    }
  });

  test("a big text file is a download unless a range is asked for", async () => {
    const { proj, mod } = rig();
    writeFileSync(join(proj, "big.log"), "x".repeat(TEXT_INLINE_MAX + 10));
    expect((await call(mod, join(proj, "big.log"))).headers.get("content-disposition")).toStartWith("attachment;");
    const ranged = await call(mod, join(proj, "big.log"), { headers: { ...HEADERS, range: "bytes=0-99" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-disposition")).toStartWith("inline;");
    expect((await ranged.text()).length).toBe(100);
  });

  test("HEAD answers the headers with no body", async () => {
    const { proj, mod } = rig();
    const res = await call(mod, join(proj, "a.txt"), { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("11");
    expect(await res.text()).toBe("");
    expect((await call(mod, join(proj, "nope.txt"), { method: "HEAD" })).status).toBe(404);
  });
});

describe("Range", () => {
  test("start-end, open end and suffix ranges answer 206 with Content-Range", async () => {
    const { proj, mod } = rig();
    const at = async (range: string) => call(mod, join(proj, "a.txt"), { headers: { ...HEADERS, range } });
    const a = await at("bytes=0-4");
    expect([a.status, await a.text(), a.headers.get("content-range")]).toEqual([206, "hello", "bytes 0-4/11"]);
    const b = await at("bytes=6-");
    expect([b.status, await b.text(), b.headers.get("content-range")]).toEqual([206, "world", "bytes 6-10/11"]);
    const c = await at("bytes=-5");
    expect([c.status, await c.text()]).toEqual([206, "world"]);
    expect((await at("bytes=8-999")).headers.get("content-range")).toBe("bytes 8-10/11");
  });

  test("a range past the end is 416; several ranges or junk are ignored (whole file)", async () => {
    const { proj, mod } = rig();
    const bad = await call(mod, join(proj, "a.txt"), { headers: { ...HEADERS, range: "bytes=50-60" } });
    expect(bad.status).toBe(416);
    expect(bad.headers.get("content-range")).toBe("bytes */11");
    for (const range of ["bytes=0-1,3-4", "items=0-1", "bytes=-"]) expect((await call(mod, join(proj, "a.txt"), { headers: { ...HEADERS, range } })).status).toBe(200);
    expect(parseRange("bytes=-0", 11)).toBe("bad");
    expect(parseRange(null, 11)).toBeNull();
  });
});

describe("what is refused", () => {
  test("traversal: .. in the path, plain or percent-encoded, and a NUL", async () => {
    const { proj, outside, mod } = rig();
    expect((await call(mod, `${proj}/../outside/secret.txt`)).status).toBe(400);
    const encoded = await mod.read(undefined as never, new URL(`${BASE}/api/files/serve?path=${encodeURIComponent(proj)}%2F%2e%2e%2Foutside%2Fsecret.txt`), new Request(BASE, { headers: HEADERS }), RW, PORT);
    expect(encoded!.status).toBe(400);
    expect((await call(mod, `${proj}/a.txt\0.png`)).status).toBe(400);
    expect((await call(mod, join(outside, "secret.txt"))).status).toBe(403);
  });

  test("a symlink out of the folder, to a folder or to a file, is 403", async () => {
    const { proj, mod } = rig();
    expect((await call(mod, join(proj, "link-out", "secret.txt"))).status).toBe(403);
    expect((await call(mod, join(proj, "file-link-out.txt"))).status).toBe(403);
  });

  test("a sibling that shares the folder's name prefix and a path outside are 403", async () => {
    const { evil, outside, mod } = rig();
    expect((await call(mod, join(evil, "secret.txt"))).status).toBe(403);
    expect((await call(mod, join(outside, "secret.txt"))).status).toBe(403);
    expect((await call(mod, "/etc/hosts")).status).toBe(403);
    expect((await call(mod, join(outside, "missing.txt"))).status).toBe(403); // never says whether an outside file exists
  });

  test(".git folders and .env files are 403 (.env.example is served), in serve and in exists", async () => {
    const { proj, mod } = rig();
    mkdirSync(join(proj, ".git"), { recursive: true });
    mkdirSync(join(proj, "sub", ".GIT"), { recursive: true });
    for (const f of [".git/config", "sub/.GIT/config", ".env", ".env.local", ".ENV"]) writeFileSync(join(proj, f), "TOKEN=x");
    writeFileSync(join(proj, ".env.example"), "TOKEN=");
    for (const f of [".git/config", "sub/.GIT/config", ".env", ".env.local", ".ENV"]) expect([f, (await call(mod, join(proj, f))).status]).toEqual([f, 403]);
    expect((await call(mod, join(proj, ".env.example"))).status).toBe(200);
    const paths = [join(proj, ".git/config"), join(proj, ".env"), join(proj, ".git"), join(proj, "a.txt")];
    const url = new URL(`${BASE}/api/files/exists?${new URLSearchParams(paths.map((p) => ["path", p]))}`);
    const files = ((await (await mod.read(undefined as never, url, new Request(url, { headers: HEADERS }), RW, PORT))!.json()) as { files: Record<string, unknown> }).files;
    expect(paths.map((p) => files[p] === null)).toEqual([true, true, true, false]);
  });

  test("a symlink out answers 403 whether its target exists or not", async () => {
    const { proj, outside, mod } = rig();
    symlinkSync(join(outside, "gone.txt"), join(proj, "dangling.txt"));
    expect((await call(mod, join(proj, "dangling.txt"))).status).toBe(403);
    expect((await call(mod, join(proj, "file-link-out.txt"))).status).toBe(403); // target exists
    expect((await call(mod, join(proj, "nothing.txt"))).status).toBe(404); // not a link: plainly missing
  });

  test("a protected folder is 403, even inside an allowed one", async () => {
    const { proj, mod } = rig();
    expect((await call(mod, join(proj, "Library", "Containers", "app", "x.txt"))).status).toBe(403);
  });

  test("a missing file is 404; a folder, a relative path and no path are not served", async () => {
    const { proj, mod } = rig();
    expect((await call(mod, join(proj, "nope.txt"))).status).toBe(404);
    expect((await call(mod, proj)).status).toBe(404);
    expect((await call(mod, "a.txt")).status).toBe(400);
    expect((await call(mod, "")).status).toBe(400);
  });

  test("no token, a wrong token, cross-site, read-only and an agent are refused", async () => {
    const { proj, mod } = rig();
    const path = join(proj, "a.txt");
    expect((await call(mod, path, { headers: {} })).status).toBe(403);
    expect((await call(mod, path, { headers: { "x-cm-token": "x".repeat(64) } })).status).toBe(403);
    expect((await call(mod, path, { headers: { ...HEADERS, "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await call(mod, path, { session: RO })).status).toBe(403);
    expect((await call(mod, path, { agent: true })).status).toBe(403);
    expect((await call(mod, path, { headers: {}, method: "HEAD" })).status).toBe(403);
  });
});

describe("exists", () => {
  test("answers many paths in one call: servable ones with their preview kind, the rest null", async () => {
    const { proj, outside, mod } = rig();
    const paths = [join(proj, "a.txt"), join(proj, "doc.pdf"), proj, join(outside, "secret.txt"), join(proj, "nope.txt")];
    const url = new URL(`${BASE}/api/files/exists?${new URLSearchParams(paths.map((p) => ["path", p]))}`);
    const res = (await mod.read(undefined as never, url, new Request(url, { headers: HEADERS }), RW, PORT))!;
    const files = ((await res.json()) as { files: Record<string, { dir: boolean; preview: string | null; rel: string | null } | null> }).files;
    expect(files[paths[0]!]).toMatchObject({ dir: false, preview: "text", rel: "a.txt" });
    expect(files[paths[1]!]).toMatchObject({ preview: "pdf" });
    expect(files[paths[2]!]).toMatchObject({ dir: true, preview: null });
    expect(files[paths[3]!]).toBeNull();
    expect(files[paths[4]!]).toBeNull();
    const none = new URL(`${BASE}/api/files/exists`);
    expect((await mod.read(undefined as never, none, new Request(none, { headers: HEADERS }), RW, PORT))!.status).toBe(400);
  });
});

describe("exists with a project", () => {
  test("root=<project id> reads a relative path inside that project; one that climbs out, a missing one and an unknown project are not found", async () => {
    const { db, cwd } = makeProject(ctx.home);
    mkdirSync(join(cwd, "src"), { recursive: true });
    writeFileSync(join(cwd, "src", "y.ts"), "y");
    const mod = makeFilesServeModule(async () => [{ raw: cwd, real: realpathSync(cwd), project: true }]);
    const ask = async (root: string, ...paths: string[]) => {
      const url = new URL(`${BASE}/api/files/exists?${new URLSearchParams([["root", root], ...paths.map((p) => ["path", p])])}`);
      return (await mod.read(db as never, url, new Request(url, { headers: HEADERS }), RW, PORT))!;
    };
    const res = await ask(cwd, "src/y.ts", "./src/y.ts", "../x", "nope.md");
    const files = ((await res.json()) as { files: Record<string, { rel: string; real: string; project: string } | null> }).files;
    expect(files["src/y.ts"]).toMatchObject({ rel: "src/y.ts", real: join(realpathSync(cwd), "src", "y.ts") });
    expect(files["./src/y.ts"]?.rel).toBe("src/y.ts");
    expect(files["../x"]).toBeNull();
    expect(files["nope.md"]).toBeNull();
    expect((await ask("/nowhere", "a.md")).status).toBe(404);
  });
});

describe("through the dashboard, with the real folder list", () => {
  test("a registered project and the browser shots folder are served; HEAD is let through the method guard", async () => {
    const { db, cwd } = makeProject(ctx.home);
    writeFileSync(join(cwd, "note.md"), "# hi");
    mkdirSync(shotsDir(), { recursive: true });
    writeFileSync(join(shotsDir(), "s.png"), "png");
    const at = (path: string, method = "GET") => handleRequest(new Request(urlOf(path), { method, headers: { ...HEADERS, host: `127.0.0.1:${PORT}` } }), db, PORT, undefined, RW)!;
    expect((await at(join(cwd, "note.md"))).status).toBe(200);
    expect((await at(join(cwd, "note.md"), "HEAD")).status).toBe(200);
    expect((await at(join(shotsDir(), "s.png"))).headers.get("content-type")).toBe("image/png");
    expect((await at(join(ctx.home, ".claude-manager", "vault.json"))).status).toBe(403);
    expect((await at(join(ctx.home, "code", "proj-other", "x.txt"))).status).toBe(403);
  });
});

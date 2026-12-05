import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openedFolders } from "../src/claude/projects.opened.ts";
import { findGit } from "../src/host/shadow.git.ts";
import { MAX_FOLDER_ENTRIES } from "../src/server/workspace.folders.ts";
import { nameProblem } from "../src/server/workspace.name.ts";
import { makeOpenModule, PRIVACY_ON } from "../src/server/workspace.open.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { BASE, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { isWin, posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
const db = new Database(":memory:");
const GIT = await findGit();
const PHONE = "https://phone.example.test"; // test-only
const mkdir = (...parts: string[]) => { const p = join(ctx.home, ...parts); mkdirSync(p, { recursive: true }); return realpathSync(p); };

type Opts = { origin?: string; session?: typeof RW; host?: string };
const headers = (o: Opts) => ({ origin: o.origin ?? BASE, "x-cm-token": TOKEN, "content-type": "application/json" });
async function browse(query = "", o: Opts = {}, mod = makeOpenModule()) {
  const url = `http://${o.host ?? `127.0.0.1:${PORT}`}/api/workspace/browse${query}`;
  const res = (await mod.read(db, new URL(url), new Request(url, { headers: o.origin ? { origin: o.origin, "x-cm-token": TOKEN } : { "x-cm-token": TOKEN } }), o.session ?? RW, PORT)) as Response;
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
async function post(path: string, body: unknown, o: Opts = {}, mod = makeOpenModule()) {
  const res = await mod.write(new Request(`${BASE}${path}`, { method: "POST", headers: headers(o), body: JSON.stringify(body) }), db, path, o.session ?? RW, PORT);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

describe("GET /api/workspace/browse", () => {
  test("lists sub-folders of HOME by default: no files, dot-folders only on request, git badge, places and parent", async () => {
    mkdir("Documents", "repo", ".git");
    mkdir("Desktop");
    mkdir(".hidden");
    writeFileSync(join(ctx.home, "file.txt"), "x");
    const { status, body } = await browse();
    expect(status).toBe(200);
    const home = realpathSync(ctx.home);
    expect(body.path).toBe(home);
    expect(body.entries.map((e: { name: string }) => e.name)).toEqual(["Desktop", "Documents"]);
    expect(body.places.map((p: { name: string }) => p.name)).toEqual(["Home", "Desktop", "Documents"]);
    const all = await browse("?hidden=1");
    expect(all.body.entries.map((e: { name: string }) => e.name)).toContain(".hidden");
    const docs = await browse(`?path=${encodeURIComponent("~/Documents")}`);
    expect(docs.body.entries).toEqual([{ name: "repo", path: join(home, "Documents", "repo"), hidden: false, git: true }]);
    expect(docs.body.parent).toBe(home);
  });

  test("resolves symlinks, sorts numerically and caps the list", async () => {
    const target = mkdir("real");
    for (const n of ["b10", "b2", "a"]) mkdir("many", n);
    symlinkSync(target, join(ctx.home, "many", "link"));
    const { body } = await browse(`?path=${encodeURIComponent(join(ctx.home, "many"))}`);
    expect(body.entries.map((e: { name: string }) => e.name)).toEqual(["a", "b2", "b10", "link"]);
    expect(body.entries.at(-1).path).toBe(target);
    expect(body.truncated).toBe(false);
    for (let i = 0; i <= MAX_FOLDER_ENTRIES; i++) mkdirSync(join(ctx.home, "big", String(i)), { recursive: true });
    const big = await browse(`?path=${encodeURIComponent(join(ctx.home, "big"))}`);
    expect(big.body.entries.length).toBe(MAX_FOLDER_ENTRIES);
    expect(big.body.truncated).toBe(true);
  });

  test("missing is 404, a file is 400, a relative path is 400", async () => {
    writeFileSync(join(ctx.home, "f"), "x");
    expect((await browse("?path=/nope/nowhere")).status).toBe(404);
    expect((await browse(`?path=${encodeURIComponent(join(ctx.home, "f"))}`)).status).toBe(400);
    expect((await browse("?path=relative")).status).toBe(400);
  });

  test("loopback only, token and writable dashboard required", async () => {
    expect((await browse("", { origin: PHONE, host: "phone.example.test" })).body.code).toBe("local-only");
    expect((await browse("", { session: RO })).status).toBe(403);
  });
});

describe("POST /api/workspace/open", () => {
  test("opens a folder and records it; refuses HOME, / and credential folders", async () => {
    const p = mkdir("Documents", "app");
    const { status, body } = await post("/api/workspace/open", { path: "~/Documents/app" });
    expect(status).toBe(200);
    expect(openedFolders()[0]).toEqual({ path: p, openedAt: body.openedAt });
    for (const bad of ["~", "/", "~/.ssh"]) {
      mkdir(".ssh");
      const r = await post("/api/workspace/open", { path: bad });
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("refused");
    }
  });

  test("a paired phone, a read-only dashboard and a bad body are refused", async () => {
    mkdir("x");
    expect((await post("/api/workspace/open", { path: "~/x" }, { origin: PHONE, session: { ...RW, access: { bind: "0.0.0.0", port: PORT, hosts: [], origins: [PHONE], proxyHosts: [] } } })).body.code).toBe("local-only");
    expect((await post("/api/workspace/open", { path: "~/x" }, { session: RO })).status).toBe(403);
    expect((await post("/api/workspace/open", { path: 1 })).status).toBe(400);
    expect(openedFolders()).toEqual([]);
  });
});

describe("POST /api/workspace/create", () => {
  test("name rules", () => {
    for (const bad of ["", "  ", "a/b", "a\\b", "..", "x..y", ".env", "a\u0001", "x".repeat(101), " lead"]) expect(nameProblem(bad)).not.toBeNull();
    expect(nameProblem("my-app 2")).toBeNull();
  });

  test("creates in HOME without git, opens it, and answers 409 the second time", async () => {
    const r = await post("/api/workspace/create", { parent: "~", name: "fresh", git: false });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ path: join(realpathSync(ctx.home), "fresh"), git: "skipped" });
    expect(existsSync(join(ctx.home, "fresh", ".git"))).toBe(false);
    expect(openedFolders()[0]?.openedAt).toBe(r.body.openedAt);
    const again = await post("/api/workspace/create", { parent: "~", name: "fresh" });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("exists");
  });

  test("refuses bad names, a parent rootProblem refuses, a missing parent, and is not recursive", async () => {
    expect((await post("/api/workspace/create", { parent: "~", name: "../evil" })).body.code).toBe("bad-name");
    mkdir(".ssh");
    expect((await post("/api/workspace/create", { parent: "~/.ssh", name: "x" })).body.code).toBe("refused");
    expect((await post("/api/workspace/create", { parent: "/", name: "x" })).body.code).toBe("refused");
    expect((await post("/api/workspace/create", { parent: "~/no/such", name: "x" })).status).toBe(404);
    expect((await post("/api/workspace/create", { parent: "~", name: "x", git: "yes" })).status).toBe(400);
    expect(existsSync(join(ctx.home, "no"))).toBe(false);
  });

  test("git missing: the folder is created and opened with a note, and no git is started", async () => {
    const started: string[][] = [];
    const mod = makeOpenModule({ find: async () => null, run: async (cmd) => (started.push(cmd), { code: 0, out: new Uint8Array(), err: "" }) });
    const r = await post("/api/workspace/create", { parent: "~", name: "nogit", git: true }, {}, mod);
    expect(r.status).toBe(201);
    expect(r.body.git).toBe("missing");
    expect(r.body.note).toContain("xcode-select");
    expect(started).toEqual([]);
  });

  test("git init runs with an isolated config", async () => {
    let env: Record<string, string> | undefined;
    const mod = makeOpenModule({ find: async () => "/fake/git", run: async (_cmd, o) => ((env = o?.env), { code: 0, out: new Uint8Array(), err: "" }) });
    process.env.GIT_DIR = "/elsewhere";
    try {
      expect((await post("/api/workspace/create", { parent: "~", name: "iso", git: true }, {}, mod)).body.git).toBe("initialized");
    } finally {
      delete process.env.GIT_DIR;
    }
    expect(env).toMatchObject({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
    expect(env?.GIT_DIR).toBeUndefined();
  });

  test.skipIf(!GIT)("real git init makes a repository", async () => {
    const r = await post("/api/workspace/create", { parent: "~", name: "repo", git: true });
    expect(r.body.git).toBe("initialized");
    expect(existsSync(join(ctx.home, "repo", ".git", "HEAD"))).toBe(true);
  });
});

describe("review fixes", () => {
  test("privacy mode: all three routes answer 403 privacy and carry no path", async () => {
    mkdir("p");
    setPrivacy(true);
    try {
      for (const r of [await browse(), await post("/api/workspace/open", { path: "~/p" }), await post("/api/workspace/create", { parent: "~", name: "n" })]) {
        expect(r.status).toBe(403);
        expect(r.body).toEqual({ error: PRIVACY_ON, code: "privacy" });
      }
    } finally {
      setPrivacy(false);
    }
    expect(existsSync(join(ctx.home, "n"))).toBe(false);
    expect(openedFolders()).toEqual([]);
  });

  test("truncated only when a real folder was capped, not for dangling links or links to files", async () => {
    for (let i = 0; i < MAX_FOLDER_ENTRIES; i++) mkdirSync(join(ctx.home, "cap", `d${String(i).padStart(4, "0")}`), { recursive: true });
    writeFileSync(join(ctx.home, "f"), "x");
    symlinkSync(join(ctx.home, "f"), join(ctx.home, "cap", "zz-file-link"));
    symlinkSync(join(ctx.home, "gone"), join(ctx.home, "cap", "zz-dangling"));
    const { body } = await browse(`?path=${encodeURIComponent(join(ctx.home, "cap"))}`);
    expect(body.entries.length).toBe(MAX_FOLDER_ENTRIES);
    expect(body.truncated).toBe(false);
    mkdirSync(join(ctx.home, "cap", "zz-real"));
    expect((await browse(`?path=${encodeURIComponent(join(ctx.home, "cap"))}`)).body.truncated).toBe(true);
  });

  posixOnly("Unix system roots").test("create refuses parents inside system roots and ~/Library, but a temp folder works", async () => {
    for (const parent of ["/usr/share", "/usr/bin", "/etc", "/Library"]) {
      const r = await post("/api/workspace/create", { parent, name: "x" });
      expect([parent, r.status, r.body.code]).toEqual([parent, 400, "refused"]);
    }
    mkdir("Library", "Caches");
    expect((await post("/api/workspace/create", { parent: "~/Library/Caches", name: "x" })).body.code).toBe("refused");
    const tmp = mkdtempSync(join(tmpdir(), "cm-parent-"));
    try {
      expect((await post("/api/workspace/create", { parent: tmp, name: "ok" })).status).toBe(201);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("name: at most 255 bytes, no format characters; a too long path is a 400", async () => {
    expect(nameProblem("\u6f22".repeat(86))).toContain("255 bytes"); // 86 chars, 258 bytes
    expect(nameProblem("\u6f22".repeat(85))).toBeNull();
    for (const cf of ["a\u202eb", "a\u200bb", "a\ufeff"]) expect(nameProblem(cf)).toContain("invisible");
    if (isWin) return; // Windows path limits differ (MAX_PATH, long-path opt-in); the OS limit part is Unix-only
    // Grow a real chain until the OS limit or 3900 bytes (Linux PATH_MAX 4096, macOS 1024); a 255 byte name then overflows either.
    let deep = realpathSync(ctx.home);
    while (deep.length < 3900) {
      const next = join(deep, "d".repeat(200));
      try {
        mkdirSync(next);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENAMETOOLONG") break;
        throw err;
      }
      deep = next;
    }
    const r = await post("/api/workspace/create", { parent: deep, name: "n".repeat(255) });
    expect([r.status, r.body.code]).toEqual([400, "bad-name"]);
    const huge = await post("/api/workspace/create", { parent: `/${"a".repeat(300)}`, name: "x" }); // one segment over NAME_MAX
    expect([huge.status, huge.body.code]).toEqual([400, "bad-path"]);
  });

  posixOnly("Unix system roots").test("browse shows credential dot-dirs and system roots but refuses to enter them", async () => {
    mkdir(".ssh", "keys");
    expect((await browse("?hidden=1")).body.entries.map((e: { name: string }) => e.name)).toContain(".ssh");
    const ssh = await browse(`?hidden=1&path=${encodeURIComponent("~/.ssh")}`);
    expect([ssh.status, ssh.body.code]).toEqual([403, "blocked"]);
    expect(JSON.stringify(ssh.body)).not.toContain("keys");
    expect((await browse("?path=/")).body.entries.map((e: { name: string }) => e.name)).toContain("usr");
    expect((await browse("?path=/usr")).body.code).toBe("blocked");
    expect((await browse(`?path=${encodeURIComponent(tmpdir())}`)).status).toBe(200);
  });
});

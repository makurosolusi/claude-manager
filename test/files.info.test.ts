import { describe, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { markActor } from "../src/server/access.guard.ts";
import { chmodPath, dirSize, fileInfo, parseMode, rwxOf } from "../src/server/files.info.ts";
import { makeFilesModule } from "../src/server/workspace.files.api.ts";
import { BASE, makeProject, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const posix = process.platform !== "win32";
let lastDb: unknown;
let lastId = ""; // the project id the API takes (the path as registered)
const project = () => {
  const { db, cwd } = makeProject(ctx.home, "info");
  lastDb = db;
  lastId = cwd;
  mkdirSync(join(cwd, "sub"));
  writeFileSync(join(cwd, "a.txt"), "hello");
  writeFileSync(join(cwd, "sub", "b.png"), "12345");
  return realpathSync(cwd);
};

describe("fileInfo", () => {
  test("a file: size, rwx/octal, dates, mime, no git outside a repo", async () => {
    const root = project();
    chmodSync(join(root, "a.txt"), 0o640);
    const i = await fileInfo(root, "a.txt");
    expect(i).toMatchObject({ path: "a.txt", name: "a.txt", type: "file", size: 5, mime: "text/plain; charset=utf-8", target: null, items: null });
    expect(new Date(i.modified).getTime()).toBeGreaterThan(0);
    if (posix) expect([i.rwx, i.octal, i.canChmod]).toEqual(["rw-r-----", "640", true]);
  });
  test("a folder lists its item count; a link reports its target and is not followed", async () => {
    const root = project();
    symlinkSync("a.txt", join(root, "ln"));
    expect(await fileInfo(root, "sub")).toMatchObject({ type: "dir", mime: "inode/directory", items: 1 });
    const l = await fileInfo(root, "ln");
    expect(l).toMatchObject({ type: "symlink", target: "a.txt", git: null });
  });
  test("a missing path is 404, .git and an escape are refused", async () => {
    const root = project();
    await expect(fileInfo(root, "nope")).rejects.toMatchObject({ status: 404 });
    await expect(fileInfo(root, ".git/config")).rejects.toMatchObject({ status: 400 });
    await expect(fileInfo(root, "../x")).rejects.toThrow();
  });
  test("git status inside a repository", async () => {
    const root = project();
    Bun.spawnSync(["git", "init", "-q"], { cwd: root });
    expect((await fileInfo(root, "a.txt")).git).toBe("untracked");
  });
  test("who last changed it: the author and day of the last commit on that very item; null without one", async () => {
    const root = project();
    expect((await fileInfo(root, "a.txt")).lastCommit).toBeNull(); // no repository
    const git = (...args: string[]) => expect(Bun.spawnSync(["git", "-c", "commit.gpgsign=false", ...args], { cwd: root }).exitCode).toBe(0);
    const commit = (name: string, at: string, ...paths: string[]) => {
      git("add", "--", ...paths);
      expect(Bun.spawnSync(["git", "-c", "commit.gpgsign=false", "commit", "-qm", "x"], { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: "a@x.test", GIT_COMMITTER_NAME: "Bot", GIT_COMMITTER_EMAIL: "b@x.test", GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } }).exitCode).toBe(0);
    };
    git("init", "-q");
    expect((await fileInfo(root, "a.txt")).lastCommit).toBeNull(); // no commit yet
    commit("Ana", "2026-12-01T10:00:00Z", "a.txt");
    writeFileSync(join(root, "[a].txt"), "x");
    commit("Budi", "2026-12-02T10:00:00Z", "sub");
    const who = async (path: string) => { const c = (await fileInfo(root, path)).lastCommit; return c && [c.author, new Date(c.at).toISOString()]; };
    expect(await who("a.txt")).toEqual(["Ana", "2026-12-01T10:00:00.000Z"]);
    expect(await who("sub")).toEqual(["Budi", "2026-12-02T10:00:00.000Z"]);
    expect(await who("[a].txt")).toBeNull(); // a name, not a pattern that matches a.txt
  });
  test.skipIf(!posix)("a link that points outside the project is still shown, with its target text only", async () => {
    const root = project();
    symlinkSync("/etc/hosts", join(root, "out"));
    expect(await fileInfo(root, "out")).toMatchObject({ type: "symlink", target: "/etc/hosts", git: null, items: null });
  });
  test("a folder's git state leaves ignored entries out", async () => {
    const root = project();
    Bun.spawnSync(["git", "init", "-q"], { cwd: root });
    writeFileSync(join(root, ".gitignore"), "*.png\n.gitignore\na.txt\n");
    expect((await fileInfo(root, "sub")).git).toBe("clean");
  });
  test("rwxOf", () => {
    expect([rwxOf(0o755), rwxOf(0o000), rwxOf(0o4644)]).toEqual(["rwxr-xr-x", "---------", "rw-r--r--"]);
  });
});

describe("dirSize", () => {
  test("sums files below a folder and says it is complete", async () => {
    const root = project();
    expect(await dirSize(root, "")).toMatchObject({ bytes: 10, complete: true });
  });
  test("stops at the entry cap and at the time cap, saying it is partial", async () => {
    const root = project();
    expect((await dirSize(root, "", Date.now, 5000, 1)).complete).toBe(false);
    let t = 0;
    expect((await dirSize(root, "", () => (t += 10_000), 5000)).complete).toBe(false);
  });
  test("a link to a folder is not walked; a file is refused", async () => {
    const root = project();
    symlinkSync(join(root, "sub"), join(root, "loop"));
    expect((await dirSize(root, "")).bytes).toBe(10);
    await expect(dirSize(root, "a.txt")).rejects.toMatchObject({ status: 400 });
  });
});

describe("chmodPath", () => {
  test.skipIf(!posix)("changes the bits and returns the new info", async () => {
    const root = project();
    const i = await chmodPath(root, "a.txt", 0o600);
    expect(i.octal).toBe("600");
    expect(lstatSync(join(root, "a.txt")).mode & 0o777).toBe(0o600);
    expect((await chmodPath(root, "sub", 0o700)).octal).toBe("700");
  });
  test.skipIf(!posix)("never follows a link, and refuses the project folder and .git", async () => {
    const root = project();
    chmodSync(join(root, "a.txt"), 0o644);
    symlinkSync("a.txt", join(root, "ln"));
    await expect(chmodPath(root, "ln", 0o777)).rejects.toMatchObject({ code: "symlink" });
    expect(lstatSync(join(root, "a.txt")).mode & 0o777).toBe(0o644);
    await expect(chmodPath(root, "", 0o700)).rejects.toMatchObject({ status: 400 });
    await expect(chmodPath(root, ".git/x", 0o700)).rejects.toThrow();
    await expect(chmodPath(root, "../out", 0o700)).rejects.toThrow();
  });
  test.skipIf(!posix)("a FIFO is refused without blocking", async () => {
    const root = project();
    Bun.spawnSync(["mkfifo", join(root, "pipe")]);
    await expect(chmodPath(root, "pipe", 0o600)).rejects.toMatchObject({ code: "special" });
  });
  test.skipIf(!posix)("a folder set to 000 can still be inspected and restored", async () => {
    const root = project();
    expect((await chmodPath(root, "sub", 0o000)).items).toBeNull();
    expect(await fileInfo(root, "sub")).toMatchObject({ octal: "000", items: null });
    expect((await dirSize(root, "sub")).complete).toBe(false);
    expect((await chmodPath(root, "sub", 0o755)).items).toBe(1);
  });
  test.skipIf(!posix)("an unreadable file (000) can be restored", async () => {
    const root = project();
    await chmodPath(root, "a.txt", 0o000);
    expect((await chmodPath(root, "a.txt", 0o644)).octal).toBe("644");
  });
  test("Windows is refused with a clear message (platform mocked)", async () => {
    const root = project();
    await expect(chmodPath(root, "a.txt", 0o600, "win32")).rejects.toMatchObject({ code: "unsupported", message: expect.stringContaining("Windows") });
  });
  test("parseMode takes three octal digits only", () => {
    expect(parseMode("644")).toBe(0o644);
    for (const bad of ["4755", "64", "888", 644, undefined, "rwx"]) expect(() => parseMode(bad)).toThrow();
  });
});

describe("API routes", () => {
  const mod = makeFilesModule(async () => ({ tracked: true }));
  const q = (root: string, path: string) => `?${new URLSearchParams({ root, path })}`;
  const read = (db: never, path: string, token = TOKEN) => {
    const url = new URL(`${BASE}${path}`);
    return Promise.resolve(mod.read(db, url, new Request(url, { headers: { "x-cm-token": token, "sec-fetch-site": "same-origin" } }), RW, PORT)) as Promise<Response>;
  };
  const post = (db: never, root: string, body: unknown, token = TOKEN, session = RW) => {
    const url = new URL(`${BASE}/api/workspace/files/chmod?${new URLSearchParams({ root })}`);
    return mod.write(new Request(url, { method: "POST", headers: { origin: BASE, "x-cm-token": token, "content-type": "application/json" }, body: JSON.stringify(body) }), db, url.pathname, session, PORT);
  };

  test("info and size need the token; chmod is a write that needs the full write gate", async () => {
    project();
    const root = lastId;
    const db = lastDb as never;
    expect((await read(db, `/api/workspace/files/info${q(root, "a.txt")}`, "wrong")).status).toBe(403);
    const info = await read(db, `/api/workspace/files/info${q(root, "a.txt")}`);
    expect(info.status).toBe(200);
    expect(((await info.json()) as { size: number }).size).toBe(5);
    expect((await read(db, `/api/workspace/files/size${q(root, "")}`)).status).toBe(200);
    expect(mod.isWrite("POST", "/api/workspace/files/chmod")).toBe(true);
    expect((await post(db, root, { path: "a.txt", mode: "600" }, "wrong")).status).toBe(403);
    expect((await post(db, root, { path: "a.txt", mode: "600" }, TOKEN, RO)).status).toBe(403);
    expect((await post(db, root, { path: "a.txt", mode: "9999" })).status).toBe(400);
    expect((await post(db, root, { path: "../x", mode: "600" })).status).toBeGreaterThanOrEqual(400);
    if (posix) expect((await post(db, root, { path: "a.txt", mode: "600" })).status).toBe(200);
  });

  test("an agent is refused chmod, and nothing changes", async () => {
    project();
    const url = new URL(`${BASE}/api/workspace/files/chmod?${new URLSearchParams({ root: lastId })}`);
    const req = new Request(url, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify({ path: "a.txt", mode: "777" }) });
    markActor(req, "manager:test");
    const before = lstatSync(join(realpathSync(lastId), "a.txt")).mode;
    expect((await mod.write(req, lastDb as never, url.pathname, RW, PORT)).status).toBe(403);
    expect(lstatSync(join(realpathSync(lastId), "a.txt")).mode).toBe(before);
  });
});

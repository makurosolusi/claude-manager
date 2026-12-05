import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { findGit, GIT_MISSING_GUIDANCE, GIT_MISSING_GUIDANCE_WIN, type Runner } from "../src/host/shadow.git.ts";
import { Projects } from "../src/host/shadow.project.ts";
import { makeProject, put, setup } from "./shadow.helpers.ts";
import { useTempHome } from "./test.home.ts";

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd: string, ...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, env: GIT_ENV }).stdout.toString().trim();
const objectCount = (dir: string) => readdirSync(join(dir, ".git", "objects"), { recursive: true }).length;

describe("shadow snapshots", () => {
  const home = useTempHome();

  test("snapshots a project and reports file stats between two trees", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "one\ntwo\n", "gone.txt": "bye\n", "keep.txt": "same\n" });
    const p = (await setup(home.home).projects.get(root))!;
    const before = await p.shadow.snap();
    put(root, "a.txt", "one\nTWO\nthree\n");
    put(root, "new.txt", "n\n");
    put(root, "bin.dat", new Uint8Array([0, 1, 2, 3]));
    rmSync(join(root, "gone.txt"));
    const after = await p.shadow.snap();
    const files = Object.fromEntries((await p.shadow.changes(before, after)).map((f) => [f.path, f]));
    expect(files["a.txt"]).toMatchObject({ status: "modified", added: 2, removed: 1, binary: false });
    expect(files["new.txt"]).toMatchObject({ status: "added", added: 1, removed: 0 });
    expect(files["gone.txt"]).toMatchObject({ status: "deleted", added: 0, removed: 1 });
    expect(files["bin.dat"]).toMatchObject({ status: "added", binary: true, added: 0 });
    expect(files["keep.txt"]).toBeUndefined();
    expect(await p.shadow.blob(after, "a.txt")).toEqual({ kind: "text", text: "one\nTWO\nthree\n" });
    expect(await p.shadow.blob(after, "gone.txt")).toEqual({ kind: "none" });
    expect(await p.shadow.blob(after, "bin.dat")).toEqual({ kind: "binary" });
  });

  test("never touches the user's own .git, and honours .gitignore and node_modules", async () => {
    const root = makeProject(home.home, "repo", { "a.txt": "x\n", ".gitignore": "secret.env\n", "node_modules/m/i.js": "m\n" });
    git(root, "init", "-q");
    git(root, "add", "a.txt");
    git(root, "commit", "-qm", "init");
    const state = () => ({ head: git(root, "rev-parse", "HEAD"), index: createHash("sha1").update(readFileSync(join(root, ".git", "index"))).digest("hex"), objects: objectCount(root) });
    const was = state();
    const p = (await setup(home.home).projects.get(root))!;
    put(root, "secret.env", "TOKEN=1\n");
    const t1 = await p.shadow.snap();
    put(root, "a.txt", "y\n");
    const t2 = await p.shadow.snap();
    expect(state()).toEqual(was); // HEAD, the index file and the object count: untouched
    expect(git(root, "status", "--porcelain")).toBe("M a.txt\n?? .gitignore\n?? node_modules/");
    expect((await p.shadow.changes(t1, t2)).map((f) => f.path)).toEqual(["a.txt"]);
    expect(await p.shadow.blob(t2, "secret.env")).toEqual({ kind: "none" });
    expect(await p.shadow.blob(t2, "node_modules/m/i.js")).toEqual({ kind: "none" });
  });

  test("serialises overlapping snapshots", async () => {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const p = (await setup(home.home).projects.get(root))!;
    const trees = await Promise.all([p.shadow.snap(), p.shadow.snap(), p.shadow.snap()]);
    expect(new Set(trees).size).toBe(1);
  });

  test("refuses home and / as projects", async () => {
    const { call } = setup(home.home);
    await expect(call("changes.list", { cwd: home.home })).rejects.toThrow(/not projects/);
    await expect(call("changes.list", { cwd: "/" })).rejects.toThrow(/not projects/);
  });
});

describe("git missing", () => {
  const home = useTempHome();
  const spy = () => {
    const calls: string[][] = [];
    const run: Runner = async (cmd) => (calls.push(cmd), { code: cmd[0] === "xcode-select" ? 2 : 0, out: new Uint8Array(), err: "" });
    return { calls, run };
  };

  test("the /usr/bin/git shim is never started without the Command Line Tools", async () => {
    const { calls, run } = spy();
    const probe = { which: () => "/usr/bin/git", platform: "darwin" };
    expect(await findGit({ ...probe, run })).toBeNull();
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const projects = new Projects({ home: join(home.home, "store"), run, probe });
    expect(await projects.get(root)).toBeNull();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c[0] === "xcode-select")).toBe(true);
  });

  test("changes.list explains it, mark is untracked, undo is 409 git-missing", async () => {
    const { run } = spy();
    const projects = new Projects({ home: join(home.home, "store"), run, probe: { which: () => "/usr/bin/git", platform: "darwin" } });
    const { changesHandlers } = await import("../src/host/host.changes.verbs.ts");
    const verbs = changesHandlers(projects, () => undefined);
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    const list = await verbs["changes.list"]!({ cwd: root }, {} as never);
    expect(list).toMatchObject({ available: false, reason: "git-missing" });
    expect((list as { guidance: string }).guidance).toBe(process.platform === "win32" ? GIT_MISSING_GUIDANCE_WIN : GIT_MISSING_GUIDANCE); // per host platform
    expect(await verbs["changes.mark"]!({ cwd: root, id: "m", phase: "before" }, {} as never)).toEqual({ tracked: false });
    await expect(verbs["changes.undo"]!({ cwd: root, entryId: "x", by: "t" }, {} as never)).rejects.toMatchObject({ code: "git-missing", reason: "conflict" });
  });

  test("another git, or the Command Line Tools present, is used", async () => {
    const run: Runner = async () => ({ code: 0, out: new Uint8Array(), err: "" });
    expect(await findGit({ which: () => "/usr/bin/git", platform: "darwin", run })).toBe("/usr/bin/git");
    expect(await findGit({ which: () => "/opt/homebrew/bin/git", platform: "darwin", run: async () => { throw new Error("must not run"); } })).toBe("/opt/homebrew/bin/git");
    expect(await findGit({ which: () => null })).toBeNull();
  });
});

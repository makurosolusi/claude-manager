import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Shadow } from "../src/host/shadow.git.ts";
import { makeProject, put, setup } from "./shadow.helpers.ts";
import { useTempHome } from "./test.home.ts";

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, env: GIT_ENV });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

describe("worktrees and nested repos in the change history", () => {
  const home = useTempHome();
  function repo(): string {
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    git(root, "init", "-q", "-b", "main");
    git(root, "add", "a.txt");
    git(root, "commit", "-qm", "init");
    return root;
  }
  const paths = (files: { path: string }[]) => files.map((f) => f.path).sort();

  test("a new worktree is not a changed file, inside .claude/worktrees or anywhere git lists one", async () => {
    const root = repo();
    const p = (await setup(home.home).projects.get(root))!;
    const before = await p.shadow.snap();
    git(root, "worktree", "add", "-q", "-b", "w1", ".claude/worktrees/agent-1");
    git(root, "worktree", "add", "-q", "-b", "w2", "side/my [wt]");
    put(root, "side/real.txt", "r\n");
    put(root, "a.txt", "2\n");
    const after = await p.shadow.snap();
    expect(paths(await p.shadow.changes(before, after))).toEqual(["a.txt", "side/real.txt"]);
    expect(await p.shadow.names(before, after)).not.toContain(".claude/worktrees/agent-1"); // not in the snapshot at all
    expect(await p.shadow.names(before, after)).not.toContain("side/my [wt]");
  });

  test("a snapshot repo made before the rule drops the worktrees it already held", async () => {
    const root = repo();
    git(root, "worktree", "add", "-q", "-b", "w1", ".claude/worktrees/agent-1");
    const p = (await setup(home.home).projects.get(root))!;
    const raw = (p.shadow as unknown as { g(a: string[]): Promise<{ out: Uint8Array }> }).g.bind(p.shadow);
    await p.shadow.snap();
    await raw(["update-index", "--add", "--cacheinfo", `160000,${git(root, "rev-parse", "HEAD")},.claude/worktrees/agent-1`]);
    const old = new TextDecoder().decode((await raw(["write-tree"])).out).trim();
    expect(await p.shadow.changes(old, await p.shadow.snap())).toEqual([]);
    expect(new TextDecoder().decode((await raw(["ls-files"])).out)).not.toContain("worktrees");
  });

  test("a nested repo is no changed file, and a folder that becomes one is not listed as deleted files", async () => {
    const root = repo();
    put(root, "lib/x.txt", "x\n");
    const p = (await setup(home.home).projects.get(root))!;
    const before = await p.shadow.snap();
    git(root, "init", "-q", "lib");
    git(join(root, "lib"), "add", "-A");
    git(join(root, "lib"), "commit", "-qm", "x");
    put(root, "a.txt", "2\n");
    expect(paths(await p.shadow.changes(before, await p.shadow.snap()))).toEqual(["a.txt"]);
  });

  test("a worktree with uncommitted files survives a snapshot, a prune and an undo", async () => {
    const root = repo();
    const { call } = setup(home.home);
    const mark = (id: string, phase: "before" | "after") => call("changes.mark", { cwd: root, id, phase });
    for (const [i, dir] of [".claude/worktrees/agent-1", "side/wt"].entries()) {
      await mark(`e${i}`, "before");
      git(root, "worktree", "add", "-q", "-b", `w${i}`, dir);
      put(root, `${dir}/work.txt`, "uncommitted\n");
      put(root, "a.txt", `edit ${i}\n`);
      await mark(`e${i}`, "after");

      await mark(`f${i}`, "before");
      // Git forgets the worktree while its folder, with the work in it, is still there.
      rmSync(join(root, ".git", "worktrees"), { recursive: true });
      git(root, "worktree", "prune");
      put(root, "a.txt", `later ${i}\n`);
      const { entry } = await mark(`f${i}`, "after");
      expect(paths(entry!.files)).toEqual(["a.txt"]); // the folder's files are not "added" by this entry

      await call("changes.undo", { cwd: root, entryId: `f${i}`, by: "t", force: true });
      const r = await call("changes.undo", { cwd: root, entryId: `e${i}`, by: "t", force: true });
      expect(r.undone).toEqual(["a.txt"]);
      expect(readFileSync(join(root, dir, "work.txt"), "utf8")).toBe("uncommitted\n");
      expect(existsSync(join(root, dir, "a.txt"))).toBe(true);
    }
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("1\n");
  });

  test("old rows with a worktree path are hidden and cannot be undone", async () => {
    const root = repo();
    const { call, projects } = setup(home.home);
    const p = (await projects.get(root))!;
    const tree = await p.shadow.snap();
    const wt = ".claude/worktrees/agent-1";
    git(root, "worktree", "add", "-q", "-b", "w1", wt);
    put(root, `${wt}/work.txt`, "uncommitted\n");
    const file = (path: string) => ({ path, status: "added" as const, added: 1, removed: 0, binary: false });
    const row = { kind: "turn" as const, managerId: "m", state: "done" as const, before: tree, after: tree };
    p.ledger.append({ ...row, id: "only", turnId: "only", at: "2026-12-01T00:00:01Z", files: [file(wt)], added: 1, removed: 0 });
    p.ledger.append({ ...row, id: "mixed", turnId: "mixed", at: "2026-12-01T00:00:02Z", files: [file(wt), file(`${wt}/work.txt`), file("b.txt")], added: 3, removed: 0 });
    const list = await call("changes.list", { cwd: root });
    expect(list.available && list.entries.map((e) => [e.id, paths(e.files), e.added])).toEqual([["mixed", ["b.txt"], 1]]);
    await expect(call("changes.undo", { cwd: root, entryId: "only", by: "t", force: true })).rejects.toMatchObject({ reason: "not_found" });
    await expect(call("changes.undo", { cwd: root, entryId: "mixed", path: `${wt}/work.txt`, by: "t", force: true })).rejects.toMatchObject({ reason: "not_found" });
    expect(readFileSync(join(root, wt, "work.txt"), "utf8")).toBe("uncommitted\n");
  });

  test("undo refuses a file that now sits in another repo", async () => {
    const root = repo();
    const { call } = setup(home.home);
    await call("changes.mark", { cwd: root, id: "e", phase: "before" });
    put(root, "lib/x.txt", "x\n");
    await call("changes.mark", { cwd: root, id: "e", phase: "after" });
    git(root, "init", "-q", "lib");
    await expect(call("changes.undo", { cwd: root, entryId: "e", by: "t", force: true })).rejects.toMatchObject({ reason: "conflict", code: "nested-repo" });
    expect(existsSync(join(root, "lib/x.txt"))).toBe(true);
  });

  test("Shadow stays usable for a project that is no git repo", async () => {
    const root = makeProject(home.home, "plain", { "a.txt": "1\n" });
    const p = (await setup(home.home).projects.get(root))!;
    expect(p.shadow).toBeInstanceOf(Shadow);
    const before = await p.shadow.snap();
    put(root, "a.txt", "2\n");
    expect(paths(await p.shadow.changes(before, await p.shadow.snap()))).toEqual(["a.txt"]);
  });
});

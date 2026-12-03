import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changesHandlers } from "../src/host/host.changes.verbs.ts";
import { bunRunner, type Runner } from "../src/host/shadow.git.ts";
import { Projects } from "../src/host/shadow.project.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { applyOp, FileError, rawFile, readText, writeText } from "../src/server/workspace.files.ts";
import { withMarks } from "../src/server/workspace.http.ts";
import { makeProject, put, setup } from "./shadow.helpers.ts";
import { useTempHome } from "./test.home.ts";

// Fixes from the independent review of Workspace phase 2.
const ctx = useTempHome();
const project = () => {
  const root = join(ctx.home, "code", "p");
  mkdirSync(join(root, ".git"), { recursive: true });
  writeFileSync(join(root, ".git", "config"), "[remote]\n\turl = https://user:token@example.com/x.git\n");
  return realpathSync(root);
};
const statusOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as FileError).status;
  }
  return 0;
};

describe("reading .git", () => {
  test("text and raw refuse .git paths, also through a symlink", () => {
    const root = project();
    symlinkSync(".git/config", join(root, "cfg"));
    symlinkSync(".git", join(root, "g"));
    for (const rel of [".git/config", ".GIT/config", "g/config", "cfg"]) {
      expect([rel, statusOf(() => readText(root, rel))]).toEqual([rel, 400]);
      expect([rel, statusOf(() => rawFile(root, rel))]).toEqual([rel, 400]);
    }
  });
});

describe("folder operations", () => {
  test("deleting a folder that holds a nested repository is refused, even confirmed; a plain folder still goes", () => {
    const root = project();
    mkdirSync(join(root, "sub", ".git"), { recursive: true });
    mkdirSync(join(root, "deep", "x", "y", ".git"), { recursive: true });
    mkdirSync(join(root, "plain"), { recursive: true });
    writeFileSync(join(root, "plain", "f.txt"), "x");
    for (const path of ["sub", "deep"]) {
      let err: FileError | undefined;
      try {
        applyOp(root, { op: "delete", path, confirm: true });
      } catch (e) {
        err = e as FileError;
      }
      expect([path, err?.status, err?.code]).toEqual([path, 400, "has-repo"]);
      expect(err?.message).toContain("This folder contains a Git repository; delete it outside Workspace");
    }
    expect(applyOp(root, { op: "delete", path: "plain", confirm: true })).toEqual({ path: "plain", created: false });
  });

  test("a folder cannot be renamed into itself", () => {
    const root = project();
    mkdirSync(join(root, "d", "e"), { recursive: true });
    expect(statusOf(() => applyOp(root, { op: "rename", from: "d", to: "d/e/d" }))).toBe(400);
    expect(statusOf(() => applyOp(root, { op: "rename", from: "d", to: "d/x" }))).toBe(400);
    expect(applyOp(root, { op: "rename", from: "d", to: "d2" }).path).toBe("d2");
  });

  test("a file with a 250-character name saves and a second save works", () => {
    const root = project();
    const rel = `${"n".repeat(246)}.txt`;
    applyOp(root, { op: "create", path: rel, text: "1" });
    writeText(root, rel, "2", "*");
    expect(readFileSync(join(root, rel), "utf8")).toBe("2");
  });
});

describe("marks never stall a save", () => {
  test("withMarks does not wait for the after mark", async () => {
    const hang = new Promise<never>(() => undefined);
    const phases: string[] = [];
    const call = (req: HostCall) => {
      const phase = (req as { args: { phase: string } }).args.phase;
      phases.push(phase);
      return phase === "after" ? hang : Promise.resolve({ tracked: true });
    };
    const out = await withMarks(call, "/p", "Edit", () => "saved");
    expect(out).toEqual({ value: "saved", tracked: true });
    expect(phases).toEqual(["before", "after"]);
  });

  test("a before-snapshot slower than the cap is untracked and the save goes on", async () => {
    const root = makeProject(ctx.home, "big", { "a.txt": "1\n" });
    const slow: Runner = async (cmd, o) => {
      if (cmd.includes("add")) await Bun.sleep(400);
      return bunRunner(cmd, o);
    };
    const projects = new Projects({ home: join(ctx.home, "ws-store"), run: slow });
    const verbs = changesHandlers(projects, () => undefined, 50);
    const mark = (phase: "before" | "after") => (verbs["changes.mark"] as (a: unknown, c: never) => Promise<{ tracked: boolean }>)({ cwd: root, id: "m1", phase, label: "Edit" }, {} as never);
    const t0 = Date.now();
    expect(await mark("before")).toEqual({ tracked: false });
    expect(Date.now() - t0).toBeLessThan(300);
    expect(await mark("after")).toEqual({ tracked: false }); // nothing was opened, so nothing is closed
    const rows = (await projects.get(root))!.rows();
    expect(rows.map((r) => `${r.id}:${r.state}`)).toEqual(["m1:untracked"]);
    await Bun.sleep(500); // the late snapshot finishes in the background without an unhandled rejection
  });
});

describe("shadow repo isolation", () => {
  test("the user's global git ignore file does not drop files from a snapshot", async () => {
    mkdirSync(join(ctx.home, ".config", "git"), { recursive: true });
    writeFileSync(join(ctx.home, ".config", "git", "ignore"), "secret.txt\n");
    mkdirSync(join(ctx.home, "xdg", "git"), { recursive: true });
    writeFileSync(join(ctx.home, "xdg", "git", "ignore"), "secret.txt\n");
    process.env.XDG_CONFIG_HOME = join(ctx.home, "xdg"); // restored by useTempHome
    const root = makeProject(ctx.home, "p2", { "a.txt": "1\n" });
    const p = (await setup(ctx.home).projects.get(root))!;
    const before = await p.shadow.snap();
    put(root, "secret.txt", "s\n");
    const files = await p.shadow.changes(before, await p.shadow.snap());
    expect(files.map((f) => f.path)).toEqual(["secret.txt"]);
  });
});

describe("undo entries", () => {
  test("record who asked for the undo", async () => {
    const { call } = setup(ctx.home);
    const root = makeProject(ctx.home, "p3", { "a.txt": "old\n" });
    await call("changes.mark", { cwd: root, id: "e1", phase: "before" });
    put(root, "a.txt", "new\n");
    await call("changes.mark", { cwd: root, id: "e1", phase: "after" });
    const undone = await call("changes.undo", { cwd: root, entryId: "e1", by: "device-7" });
    expect(undone.entry).toMatchObject({ kind: "undo", label: "Undo", by: "device-7" });
  });
});

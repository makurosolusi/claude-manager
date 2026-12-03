import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { ChangeEntry } from "../src/host/shadow.types.ts";
import { makeProject, put, setup } from "./shadow.helpers.ts";
import { useTempHome } from "./test.home.ts";

const read = (root: string, rel: string) => readFileSync(join(root, rel), "utf8");

describe("undo", () => {
  const home = useTempHome();

  /** Runs `edit` between a before and an after mark; returns the closed entry. */
  async function edited(call: ReturnType<typeof setup>["call"], cwd: string, id: string, edit: () => void): Promise<ChangeEntry> {
    expect(await call("changes.mark", { cwd, id, phase: "before" })).toEqual({ tracked: true });
    edit();
    const r = await call("changes.mark", { cwd, id, phase: "after" });
    expect(r.tracked).toBe(true);
    return r.entry!;
  }

  test("a file and a whole reply: modified is restored, added is deleted, deleted comes back", async () => {
    const { call } = setup(home.home);
    const root = makeProject(home.home, "p", { "a.txt": "old\n", "b.txt": "b\n", "keep.txt": "k\n" });
    const e = await edited(call, root, "e1", () => { put(root, "a.txt", "new\n"); put(root, "added.txt", "x\n"); rmSync(join(root, "b.txt")); });
    expect(e.files.map((f) => `${f.status}:${f.path}`).sort()).toEqual(["added:added.txt", "deleted:b.txt", "modified:a.txt"]);

    const one = await call("changes.undo", { cwd: root, entryId: "e1", path: "a.txt", by: "t" });
    expect(one).toMatchObject({ undone: ["a.txt"], conflicts: [] });
    expect(read(root, "a.txt")).toBe("old\n");
    expect(existsSync(join(root, "added.txt"))).toBe(true);

    const all = await call("changes.undo", { cwd: root, entryId: "e1", by: "t" });
    expect(all.undone.sort()).toEqual(["added.txt", "b.txt"]); // a.txt was already back: not counted, so "Undid N files" matches the entry
    expect(existsSync(join(root, "added.txt"))).toBe(false);
    expect(read(root, "b.txt")).toBe("b\n");
    expect(read(root, "keep.txt")).toBe("k\n");
    expect(all.entry).toMatchObject({ kind: "undo", undoOf: "e1", state: "done", label: "Undo" }); // no internal caller name in the label
  });

  test("a file changed since is a conflict: nothing is written without force, force overwrites", async () => {
    const { call } = setup(home.home);
    const root = makeProject(home.home, "p", { "a.txt": "old\n", "b.txt": "b\n" });
    await edited(call, root, "e1", () => { put(root, "a.txt", "agent\n"); put(root, "b.txt", "agent b\n"); });
    put(root, "a.txt", "user edit\n");
    const refused = await call("changes.undo", { cwd: root, entryId: "e1", by: "t" });
    expect(refused).toEqual({ undone: [], conflicts: ["a.txt"], entry: null });
    expect(read(root, "a.txt")).toBe("user edit\n");
    expect(read(root, "b.txt")).toBe("agent b\n"); // b.txt was fine, but the whole undo is held back
    const forced = await call("changes.undo", { cwd: root, entryId: "e1", force: true, by: "t" });
    expect(forced.entry).not.toBeNull();
    expect(read(root, "a.txt")).toBe("old\n");
    expect(read(root, "b.txt")).toBe("b\n");
  });

  test("undoing an undo restores the file", async () => {
    const { call } = setup(home.home);
    const root = makeProject(home.home, "p", { "a.txt": "old\n" });
    await edited(call, root, "e1", () => put(root, "a.txt", "new\n"));
    const u1 = await call("changes.undo", { cwd: root, entryId: "e1", by: "t" });
    expect(read(root, "a.txt")).toBe("old\n");
    const u2 = await call("changes.undo", { cwd: root, entryId: u1.entry!.id, by: "t" });
    expect(read(root, "a.txt")).toBe("new\n");
    expect(u2.entry).toMatchObject({ kind: "undo", undoOf: u1.entry!.id });
  });

  test("never writes through a symlink, and an unsafe path refuses the whole undo", async () => {
    const { call } = setup(home.home);
    const root = makeProject(home.home, "p", { "a.txt": "old\n", "ok.txt": "old\n" });
    const outside = makeProject(home.home, "outside", { "target.txt": "outside\n" });
    await edited(call, root, "e1", () => { put(root, "a.txt", "new\n"); put(root, "ok.txt", "new\n"); });
    rmSync(join(root, "a.txt"));
    symlinkSync(join(outside, "target.txt"), join(root, "a.txt")); // a.txt is now a link out of the project
    await expect(call("changes.undo", { cwd: root, entryId: "e1", force: true, by: "t" })).rejects.toThrow(/outside the project/);
    expect(read(outside, "target.txt")).toBe("outside\n");
    expect(read(root, "ok.txt")).toBe("new\n"); // nothing was written

    rmSync(join(root, "a.txt"));
    mkdirSync(join(root, "dir"));
    await edited(call, root, "e2", () => put(root, "dir/f.txt", "x\n"));
    rmSync(join(root, "dir"), { recursive: true });
    symlinkSync(outside, join(root, "dir")); // the folder was swapped for a link out
    await expect(call("changes.undo", { cwd: root, entryId: "e2", force: true, by: "t" })).rejects.toThrow(/outside the project/);
    expect(existsSync(join(outside, "f.txt"))).toBe(false);
  });

  test("404 for unknown entry or path, 409 for an open or untracked entry", async () => {
    const { call, projects } = setup(home.home);
    const root = makeProject(home.home, "p", { "a.txt": "1\n" });
    await edited(call, root, "e1", () => put(root, "a.txt", "2\n"));
    await expect(call("changes.undo", { cwd: root, entryId: "nope", by: "t" })).rejects.toMatchObject({ reason: "not_found" });
    await expect(call("changes.undo", { cwd: root, entryId: "e1", path: "zzz", by: "t" })).rejects.toMatchObject({ reason: "not_found" });
    await call("changes.mark", { cwd: root, id: "e2", phase: "before" });
    await expect(call("changes.undo", { cwd: root, entryId: "e2", by: "t" })).rejects.toMatchObject({ reason: "conflict", code: "open" });
    await expect(call("changes.diff", { cwd: root, entryId: "e2", path: "a.txt" })).rejects.toMatchObject({ reason: "conflict", code: "open" });
    const p = (await projects.get(root))!;
    p.untracked({ id: "u1", kind: "turn", managerId: "m", turnId: "u1" });
    await expect(call("changes.undo", { cwd: root, entryId: "u1", by: "t" })).rejects.toMatchObject({ reason: "conflict", code: "untracked" });
  });
});

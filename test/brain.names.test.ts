import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../src/app.paths.ts";
import { addNote } from "../src/brain/brain.memory.ts";
import { MIRROR_FILE } from "../src/brain/brain.mirror.ts";
import { DECODE_TTL_MS, decodeKey, decodeKeyCached, describeRow, encodePath, foldWorktrees, shortName, worktreeOf } from "../src/brain/brain.names.ts";
import { searchAllBrains } from "../src/brain/brain.search.ts";
import { readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { emptyBrain, emptySections, type BrainListRow } from "../src/brain/brain.types.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const dir = (...parts: string[]) => { const p = join(home.home, ...parts); mkdirSync(p, { recursive: true }); return p; };
const row = (key: string, updatedAt: string, tasks = 1): BrainListRow => ({ key, updatedAt, counts: { ...Object.fromEntries(Object.keys(emptySections()).map((s) => [s, 0])), tasks } as BrainListRow["counts"] });

describe("decodeKey", () => {
  test("a path with dashes, dots and underscores decodes to the folder that exists", () => {
    const path = dir("Documents", "projects", "bun-pm-dashboard");
    dir("Documents", "projects", "bun"); // a shorter name that also prefixes the key must not win
    const odd = dir("work", "my.app", "web_ui");
    expect(decodeKey(encodePath(path))).toEqual({ path, exists: true });
    expect(decodeKey(encodePath(odd))).toEqual({ path: odd, exists: true });
  });
  test("a folder that is gone keeps the deepest existing folder and the rest as one segment", () => {
    const parent = dir("Documents", "projects");
    const d = decodeKey(encodePath(join(parent, "gone-app")));
    expect(d).toEqual({ path: join(parent, "gone-app"), exists: false });
    expect(shortName(d.path)).toBe("projects/gone-app");
  });
  test("a symlink loop on the way is no match, never an error", () => {
    const base = dir("loops");
    symlinkSync(join(base, "a"), join(base, "b"));
    symlinkSync(join(base, "b"), join(base, "a"));
    const key = encodePath(join(base, "a", "proj"));
    expect(decodeKey(key)).toEqual({ path: join(base, "a", "proj"), exists: false }); // "a" reads as ELOOP: kept, the rest left over
    expect(describeRow(row(key, "x"))).toMatchObject({ missing: true, name: "a/proj" });
  });
  test("decoded names are cached for a short while, then read again", () => {
    const path = dir("cached", "app");
    const key = encodePath(path);
    const t0 = Date.now();
    expect(decodeKeyCached(key, t0).exists).toBe(true);
    rmSync(path, { recursive: true });
    expect(decodeKeyCached(key, t0 + 1000).exists).toBe(true); // within the TTL: the cached answer
    expect(decodeKeyCached(key, t0 + DECODE_TTL_MS + 1).exists).toBe(false);
  });
  test("a key that is no absolute path is returned as is", () => {
    expect(decodeKey("proj-a")).toEqual({ path: "proj-a", exists: false });
  });
});

describe("worktrees", () => {
  const parent = "-Users-me-acme-web";
  const wt = `${parent}--claude-worktrees-agent-a3105994ea50a4ec6`;
  test("worktreeOf finds the parent project and the worktree name", () => {
    expect(worktreeOf(wt)).toEqual({ parent, name: "agent-a3105994ea50a4ec6" });
    expect(worktreeOf(encodePath("/w/app/.claude/worktrees/fix-1"))).toEqual({ parent: "-w-app", name: "fix-1" });
    expect(worktreeOf(parent)).toBeNull();
  });
  test("worktree rows fold under their parent; a parent without a brain gets a zero-note row", () => {
    const orphan = "-w-solo--claude-worktrees-agent-1";
    const folded = foldWorktrees([row(wt, "2026-12-04T00:00:00.000Z", 3), row(parent, "2026-12-01T00:00:00.000Z"), row(orphan, "2026-12-02T00:00:00.000Z", 2)]);
    expect(folded.map((r) => r.key)).toEqual(["-w-solo", parent]);
    expect(folded[1]!.worktrees!.map((w) => [w.key, w.name])).toEqual([[wt, "agent-a3105994ea50a4ec6"]]);
    expect(folded[0]).toMatchObject({ counts: { tasks: 0 }, name: "w-solo", path: join("/", "w-solo"), missing: true, updatedAt: "2026-12-02T00:00:00.000Z" });
    expect(folded[0]!.worktrees![0]!.counts.tasks).toBe(2);
  });
});

describe("describeRow", () => {
  test("names a row from its meta cwd or its decoded key, flags a missing folder and a mirror", () => {
    const path = dir("code", "claude-smart-model");
    const key = encodePath(path);
    expect(describeRow(row(key, "2026-12-01T00:00:00.000Z"))).toMatchObject({ name: "code/claude-smart-model", path });
    expect(describeRow(row(key, "x")).missing).toBeUndefined();
    expect(describeRow({ ...row("-k", "x"), cwd: "/nowhere/at/all" })).toMatchObject({ name: "at/all", path: "/nowhere/at/all", missing: true });
    mkdirSync(join(claudeDir(), "projects", key, "memory"), { recursive: true });
    writeFileSync(join(claudeDir(), "projects", key, "memory", MIRROR_FILE), "x");
    expect(describeRow(row(key, "x")).mirrored).toBe(true);
  });
});

describe("searchAllBrains", () => {
  test("finds notes holding every word across projects and global notes, global first", async () => {
    for (const [key, task] of [["-p-one", "Fix the login redirect"], ["-p-two", "Login page copy"]] as const) {
      const b = emptyBrain();
      b.sections.tasks = [{ id: "b1", text: task, src: "owner", at: "2026-12-01T00:00:00.000Z" }];
      writeBrain(key, b, readBrain(key).etag);
    }
    await addNote({ scope: "global", text: "Login uses passkeys", actor: "owner" });
    const hits = searchAllBrains("LOGIN");
    expect(hits[0]).toMatchObject({ key: "_global", text: "Login uses passkeys" });
    expect(hits.slice(1).map((h) => [h.key, h.section, h.id]).sort()).toEqual([["-p-one", "tasks", "b1"], ["-p-two", "tasks", "b1"]]);
    expect(searchAllBrains("login redirect").map((h) => h.key)).toEqual(["-p-one"]);
    expect(searchAllBrains("login", 1)).toHaveLength(1);
    expect(() => searchAllBrains("  ")).toThrow(/at least one word/);
  });
});

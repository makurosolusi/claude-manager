import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeFilesModule } from "../src/server/workspace.files.api.ts";
import { searchFiles, type SearchResult } from "../src/server/workspace.files.search.ts";
import { BASE, makeProject, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

// GET /api/workspace/files/search: finds names in folders the tree never opened (T-870), read-only and confined to the project.

const ctx = useTempHome();
const files = makeFilesModule(async () => ({ tracked: true }));
const touch = (cwd: string, rel: string) => { mkdirSync(dirname(join(cwd, rel)), { recursive: true }); writeFileSync(join(cwd, rel), "x"); };
const search = (db: never, cwd: string, q: string, dir?: string) => {
  const url = new URL(`${BASE}/api/workspace/files/search?${new URLSearchParams({ root: cwd, q, ...(dir === undefined ? {} : { dir }) })}`);
  return files.read(db, url, new Request(url, { headers: { origin: BASE, "x-cm-token": TOKEN } }), RW);
};
/** A project whose path is already real (the route and the tree hand the walk a real path). */
const project = (name?: string) => makeProject(realpathSync(ctx.home), name);

describe("files search route", () => {
  test("finds a file in an unopened nested folder, case-insensitively, folders too", async () => {
    const { cwd } = project();
    touch(cwd, "uploads/2026/Report-Final.pdf");
    touch(cwd, "src/a.ts");
    const out = await searchFiles(cwd, "report");
    expect(out.results).toEqual([{ path: "uploads/2026/Report-Final.pdf", kind: "file" }]);
    expect((await searchFiles(cwd, "uploads")).results).toEqual([{ path: "uploads", kind: "dir" }, { path: "uploads/2026", kind: "dir" }, { path: "uploads/2026/Report-Final.pdf", kind: "file" }]);
  });

  test("never lists .git, node_modules, build output or names from .gitignore", async () => {
    const { cwd } = project();
    touch(cwd, ".git/needle.txt");
    touch(cwd, "node_modules/pkg/needle.js");
    touch(cwd, "dist/needle.js");
    touch(cwd, "cache/needle.js");
    touch(cwd, "ok/needle.md");
    writeFileSync(join(cwd, ".gitignore"), "cache/\n# c\n");
    expect((await searchFiles(cwd, "needle")).results.map((r) => r.path)).toEqual(["ok/needle.md"]);
  });

  test("stops at the result cap and says so; the entry budget caps the walk too", async () => {
    const { cwd } = project();
    for (let i = 0; i < 12; i++) touch(cwd, `d/hit${i}.txt`);
    const out = await searchFiles(cwd, "hit", "", { results: 5, entries: 1000, ms: 5000 });
    expect(out.results).toHaveLength(5);
    expect(out.capped).toBe(true);
    expect((await searchFiles(cwd, "hit", "", { results: 100, entries: 3, ms: 5000 })).capped).toBe(true);
    expect((await searchFiles(cwd, "hit")).capped).toBe(false);
  });

  test("a link is neither listed nor walked, so nothing outside the project is found", async () => {
    const { cwd } = project("inside");
    const outside = join(ctx.home, "outside");
    touch(outside, "secret-needle.txt");
    symlinkSync(outside, join(cwd, "link"));
    expect((await searchFiles(cwd, "needle")).results).toEqual([]);
  });

  test("a dir that escapes the project is refused over HTTP; a good query answers JSON", async () => {
    const { db, cwd } = makeProject(ctx.home); // the route resolves the project id to its real folder itself
    touch(cwd, "a/b/target.txt");
    for (const dir of ["..", "../x", "/etc", "a/../.."]) expect((await search(db as never, cwd, "t", dir))?.status).toBe(400);
    const ok = await search(db as never, cwd, "TARGET");
    expect(ok?.status).toBe(200);
    expect(((await ok!.json()) as SearchResult).results).toEqual([{ path: "a/b/target.txt", kind: "file" }]);
    expect(((await (await search(db as never, cwd, "t", "a"))!.json()) as SearchResult).results.map((r) => r.path)).toEqual(["a/b/target.txt"]);
    expect(((await (await search(db as never, cwd, "  "))!.json()) as SearchResult).results).toEqual([]);
  });
});

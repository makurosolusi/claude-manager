import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { knownProjects } from "../src/claude/claude.projects.ts";
import { addOpenedFolder, MAX_OPENED_FOLDERS, openedFile, openedFolders } from "../src/claude/projects.opened.ts";
import { projectsCommand } from "../src/commands/projects.command.ts";
import { openDb } from "../src/db/db.schema.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { rootProblem } from "../src/server/workspace.path.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const dir = (name: string) => { const p = join(ctx.home, name); mkdirSync(p, { recursive: true }); return realpathSync(p); };

async function add(...args: string[]): Promise<{ code: number; out: string }> {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const code = await projectsCommand.run(["add", ...args]);
    return { code, out: log.mock.calls.map((c) => String(c[0])).join("\n") };
  } finally {
    log.mockRestore();
  }
}

describe("rootProblem", () => {
  test("refuses /, HOME, files and missing paths; accepts a folder", () => {
    writeFileSync(join(ctx.home, "f.txt"), "x");
    expect(rootProblem("/")).toContain("home folder");
    expect(rootProblem(ctx.home)).toContain("home folder");
    expect(rootProblem(join(ctx.home, "f.txt"))).toContain("not a folder");
    expect(rootProblem(join(ctx.home, "nope"))).toContain("no longer exists");
    expect(rootProblem(dir("proj"))).toBeNull();
  });
});

describe("projects add", () => {
  test("--json prints ok, the real path and openedAt, and saves it", async () => {
    const p = dir("proj");
    const { code, out } = await add(p, "--json");
    const reply = JSON.parse(out);
    expect(code).toBe(0);
    expect(reply).toMatchObject({ ok: true, path: p });
    expect(openedFolders()).toEqual([{ path: p, openedAt: reply.openedAt }]);
  });

  test("refusals exit non-zero with a JSON error and save nothing", async () => {
    for (const bad of ["/", ctx.home, join(ctx.home, "missing")]) {
      const { code, out } = await add(bad, "--json");
      expect(code).toBe(1);
      expect(JSON.parse(out)).toMatchObject({ ok: false, error: expect.stringContaining("projects add") });
    }
    expect(openedFolders()).toEqual([]);
  });
});

describe("opened folders", () => {
  test("adding twice dedupes and moves it to the front; the list is capped", () => {
    const a = dir("a"), b = dir("b");
    addOpenedFolder(a, new Date(1000));
    addOpenedFolder(b, new Date(2000));
    addOpenedFolder(a, new Date(3000));
    expect(openedFolders().map((f) => f.path)).toEqual([a, b]);
    for (let i = 0; i < MAX_OPENED_FOLDERS + 5; i++) addOpenedFolder(join(ctx.home, `x${i}`), new Date(4000 + i));
    expect(openedFolders()).toHaveLength(MAX_OPENED_FOLDERS);
    expect(openedFolders()[0]!.path).toBe(join(ctx.home, `x${MAX_OPENED_FOLDERS + 4}`));
  });

  test("a broken file reads as empty", () => {
    mkdirSync(join(ctx.app, "workspace"), { recursive: true });
    writeFileSync(openedFile(), "{nope");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    expect(openedFolders()).toEqual([]);
    warn.mockRestore();
  });

  test("an added folder is a known project and in /api/workspace/roots at once, with openedAt", async () => {
    const p = dir("fresh");
    const db = openDb();
    expect(knownProjects(db).some((k) => k.cwd === p)).toBe(false);
    const openedAt = addOpenedFolder(p);
    expect(knownProjects(db).find((k) => k.cwd === p)).toMatchObject({ manager: false });
    const res = await handleRequest(new Request("http://127.0.0.1:5757/api/workspace/roots", { headers: { host: "127.0.0.1:5757" } }), db, 5757);
    const roots = ((await res!.json()) as { roots: { id: string; openedAt?: string }[] }).roots;
    expect(roots.find((r) => r.id === p)?.openedAt).toBe(openedAt);
    db.close();
  });
});

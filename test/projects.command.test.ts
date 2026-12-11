import type { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join, resolve, win32 } from "node:path";
import { projectsCommand } from "../src/commands/projects.command.ts";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { useTempHome } from "./test.home.ts";
import { isWin } from "./test.platform.ts";

const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token

async function run(...args: string[]): Promise<string[]> {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await projectsCommand.run(args)).toBe(0);
    return log.mock.calls.flatMap((c) => String(c[0]).split("\n"));
  } finally {
    log.mockRestore();
  }
}
const config = () => readFileSync(configPath(), "utf8");

describe("projects hide / unhide / list", () => {
  test("hide prints the resulting sorted list; unhide removes and an empty list drops the key", async () => {
    expect(await run("list", "--hidden")).toEqual(["(no hidden projects)"]);
    const [a, b] = [resolve("/w/a"), resolve("/w/b")]; // D:\w\a on Windows
    expect(await run("hide", "/w/b", "/w/a/")).toEqual([a, b]);
    expect(await run("list", "--hidden")).toEqual([a, b]);
    expect(await run("unhide", "/w/a")).toEqual([b]);
    expect(await run("unhide", "/w/b")).toEqual(["(no hidden projects)"]);
    expect(JSON.parse(config())).not.toHaveProperty("hiddenProjects");
  });

  test("~ and relative paths resolve to absolute entries", async () => {
    mkdirSync(join(ctx.home, "rel"));
    const dir = realpathSync(join(ctx.home, "rel")); // process.cwd() is the real path (macOS /var -> /private/var)
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      expect(await run("hide", "~", "~/code/x", ".", "../up")).toEqual([ctx.home, join(ctx.home, "code/x"), dir, join(dir, "../up")].sort());
    } finally {
      process.chdir(cwd);
    }
  });

  test("a no-op hide writes nothing; bad input is a CliError", async () => {
    await run("hide", "/w/a");
    const text = config();
    await run("hide", "/w/a");
    expect(config()).toBe(text);
    await expect(projectsCommand.run(["hide", "/"])).rejects.toThrow(isWin ? /a drive root would hide every project/ : /"\/"/);
    await expect(projectsCommand.run(["hide"])).rejects.toThrow("projects hide: missing paths.\n\nUsage: claude-manager projects");
    await expect(projectsCommand.run(["nope"])).rejects.toThrow('projects: unknown subcommand "nope".');
    await expect(projectsCommand.run(["hide", "--hidden", "/w/a"])).rejects.toThrow(/--hidden/);
    expect(config()).toBe(text);
  });

  test("list leaves hidden projects out and reports the count", async () => {
    const db: Database = openDb();
    const ts = new Date().toISOString();
    for (const [i, cwd] of ["/w/a", "/w/a/sub", "/w/c"].map((p) => resolve(p)).entries()) {
      db.run("INSERT INTO sessions (id, project_cwd, first_ts, last_ts) VALUES (?, ?, ?, ?)", [`s${i}`, cwd, ts, ts]);
      db.run(
        `INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
         VALUES (?, ?, ?, 'm', 1, 0, 0, 0, 1, 0, 0, 1, 'test', 0)`,
        [`m${i}`, `s${i}`, ts],
      );
    }
    db.close();
    await run("hide", "/w/a");
    expect(await run("list")).toEqual([resolve("/w/c"), '(2 hidden; run "claude-manager projects list --hidden")']);
  });
});

describe("CLI and API write the same config.json", () => {
  test("byte-identical for the same hide and unhide steps", async () => {
    const db = openDb();
    // The CLI resolves against the current drive on Windows; the API takes the absolute paths the page sends.
    const abs = (p: string) => (isWin ? win32.resolve(p) + (p.endsWith("/") ? "\\" : "") : p);
    const paths = ["/w/z/", "/w/a", "/w/a", "/w/m/x/../y"].map(abs);
    await run("hide", ...paths);
    await run("unhide", "/w/z");
    const viaCli = config();

    rmSync(configPath());
    const headers = async () => {
      const etag = (await ((await handleRequest(new Request(`${BASE}/api/projects/hidden`), db, PORT))!).json()).etag as string;
      return { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag };
    };
    for (const body of [{ add: paths }, { remove: [abs("/w/z")] }]) {
      const res = await handleRequest(new Request(`${BASE}/api/projects/hidden`, { method: "PUT", headers: await headers(), body: JSON.stringify(body) }), db, PORT, undefined, { readOnly: false, token: TOKEN });
      expect(res!.status).toBe(200);
    }
    db.close();
    expect(existsSync(configPath())).toBe(true);
    expect(config()).toBe(viaCli);
  });
});

describe("projects clean", () => {
  test("--dry-run on an empty project list says there is nothing to clean", async () => {
    expect(await run("clean", "--dry-run")).toEqual(["Nothing to clean."]);
  });

  test("a young worktree of an opened repo is left alone, dry run or not", async () => {
    const repo = join(ctx.home, "proj");
    const wt = join(ctx.home, "proj-wt");
    mkdirSync(repo);
    const git = (...a: string[]) => expect(Bun.spawnSync(["git", "-C", repo, ...a], { env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).exitCode).toBe(0);
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "init");
    git("worktree", "add", "-q", wt, "-b", "feat");
    await run("add", repo);
    expect(await run("clean", "--dry-run")).toEqual(["Nothing to clean."]);
    expect(await run("clean")).toEqual(["Nothing to clean."]);
    expect(existsSync(wt)).toBe(true);
  });
});

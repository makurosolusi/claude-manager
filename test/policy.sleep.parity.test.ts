import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { PolicyResponse } from "../src/server/policy.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";

const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const ENV_KEYS = ["HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_MANAGER_HOME", "CLAUDE_MANAGER_DEV_POLICY"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
/** Local 22:00, so `--until 07:00` is 9 h ahead whatever the machine's zone. */
const NOW = new Date(2026, 10, 28, 22, 0, 0);
let homes: string[] = [];
let repo: string;
let cwd: string;
let db: Database;

function useHome(home: string) {
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
  process.env.CLAUDE_MANAGER_HOME = join(home, ".claude-manager");
  process.env.CLAUDE_MANAGER_DEV_POLICY = "1"; // source-run hook opt-in
}
async function cli(home: string, argv: string[]) {
  useHome(home);
  const log = console.log;
  console.log = () => {};
  try {
    expect(await run(argv)).toBe(0);
  } finally {
    console.log = log;
  }
}
async function api(home: string, method: string, body?: unknown) {
  useHome(home);
  const etag = ((await (await handleRequest(new Request(`${BASE}/api/policy`), db, PORT, undefined, RW))!.json()) as PolicyResponse).etag;
  const headers = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag };
  const req = new Request(`${BASE}/api/policy/sleep`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = (await handleRequest(req, db, PORT, undefined, RW))!;
  expect(res.status).toBe(200);
}
/** config.json, settings.json and snapshot bytes, with the home path replaced (snapshot `owned` keys are absolute). */
function files(home: string) {
  useHome(home);
  const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8").replaceAll(home, "<HOME>") : "none");
  return { config: read(configPath()), settings: read(join(home, ".claude", "settings.json")), snapshot: read(policySnapshotPath()) };
}

beforeEach(async () => {
  cwd = process.cwd();
  db = openDb();
  homes = [mkdtempSync(join(tmpdir(), "cm-spar-a-")), mkdtempSync(join(tmpdir(), "cm-spar-b-"))];
  // One repo outside both homes, so projectDir is the same string in both configs.
  repo = realpathSync(mkdtempSync(join(tmpdir(), "cm-spar-repo-")));
  mkdirSync(join(repo, ".git"));
  process.chdir(repo);
  setSystemTime(NOW);
  for (const h of homes) {
    await cli(h, ["install"]);
    await cli(h, ["policy", "apply", "balanced", "--yes"]);
  }
});
afterEach(() => {
  setSystemTime();
  process.chdir(cwd);
  db.close();
  for (const d of [...homes, repo]) rmSync(d, { recursive: true, force: true });
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

test("CLI sleep on/off and PUT/DELETE /api/policy/sleep leave identical config, settings and snapshot bytes", async () => {
  const [a, b] = homes as [string, string];
  const awake = files(a);
  expect(files(b)).toEqual(awake);

  await cli(a, ["sleep", "on", "--yes", "--until", "07:00"]);
  await api(b, "PUT", { until: "07:00", confirm: true });
  expect(files(b)).toEqual(files(a));
  const sleep = JSON.parse(files(a).config).policy.sleep;
  expect(sleep).toMatchObject({ since: NOW.toISOString(), projectDir: repo, maxContinues: 10 });
  expect(new Date(sleep.until).getHours()).toBe(7);
  expect(JSON.parse(files(a).snapshot).sleep.projectDir).toBe(repo);

  await cli(a, ["sleep", "off"]);
  await api(b, "DELETE");
  expect(files(b)).toEqual(files(a));
  expect(files(a).settings).toBe(awake.settings);
  expect(JSON.parse(files(a).config).policy.lastSleep.how).toBe("off");
});

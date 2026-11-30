import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runConfig } from "../src/commands/config.command.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { smartDefaults } from "../src/config/config.smart.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { CONFIG_ELSEWHERE, SETTINGS } from "../src/control/config.settings.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let host: { stop(): void } | null = null;
afterEach(() => { host?.stop(); host = null; });

async function cli(args: string[], env: NodeJS.ProcessEnv = {}) {
  const lines: string[] = [];
  try {
    const code = await runConfig(args, { out: (t) => void lines.push(t), env });
    return { code, text: lines.join("\n"), json: args.includes("--json") ? JSON.parse(lines.at(-1)!) : null };
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    return { code: err.exitCode, text: err.message, json: null };
  }
}
const raw = () => (existsSync(configPath()) ? JSON.parse(readFileSync(configPath(), "utf8")) : {});

test("the table has every field of config.json, or says which command sets it", async () => {
  const keys = [...Object.keys(MANAGERS_DEFAULTS), ...Object.keys(smartDefaults()).map((k) => `smart.${k}`)];
  const own = [...Object.keys(await loadConfig()), "archiveEmptySessions", "dashboardPrivacy", "hiddenProjects", "policy", "smart", "roleOverrides"];
  const listed = (k: string) => k in CONFIG_ELSEWHERE || SETTINGS.some((s) => s.key === k || s.key.startsWith(`${k}.`));
  // budgetOverride is today's "+$5", set by `budget add`.
  expect([...keys, ...own].filter((k) => k !== "smart.budgetOverride" && !listed(k))).toEqual([]);
});

test("list and get give value, allowed values, default, meaning and when it applies", async () => {
  const { json } = await cli(["list", "--json"]);
  expect(json.settings).toHaveLength(SETTINGS.length);
  for (const s of json.settings) expect([s.key, !!s.summary && !!s.allowed && !!s.applies && s.default !== undefined]).toEqual([s.key, true]);
  expect((await cli(["get", "hostMaxManagers", "--json"])).json).toMatchObject({ ok: true, setting: { value: 4, default: 4, allowed: "1 to 16", type: "int" } });
  expect((await cli(["get", "smart.routing"])).text).toContain("auto|saver|off");
});

test("every default reads back as the default on a fresh install", async () => {
  const c = await loadConfig();
  for (const s of SETTINGS) expect([s.key, s.get(c)]).toEqual([s.key, s.default]);
});

test("set writes a plain key, reset removes it, and both report from and to", async () => {
  expect((await cli(["set", "hostMaxManagers", "8", "--json"])).json).toMatchObject({ ok: true, from: 4, to: 8, changed: true, applies: "host restart" });
  expect(raw().hostMaxManagers).toBe(8);
  expect((await cli(["reset", "hostMaxManagers", "--json"])).json).toMatchObject({ from: 8, to: 4 });
  expect(raw()).not.toHaveProperty("hostMaxManagers");
  await cli(["set", "storePromptText", "off"]);
  expect(raw().storePromptText).toBe(false);
});

test("tiers, routing, budget and archived sessions go through the page's operations", async () => {
  await cli(["set", "tiers.basic", "claude-haiku-5"]);
  await cli(["set", "smart.routing", "saver"]);
  await cli(["set", "smart.budget.weeklyUsd", "99.5"]);
  await cli(["set", "archiveEmptySessions", "false"]);
  const c = raw();
  expect([c.tiers.basic, c.smart.routing, c.smart.budget.weeklyUsd, c.archiveEmptySessions]).toEqual(["claude-haiku-5", "saver", 99.5, false]);
  await cli(["reset", "smart.budget.weeklyUsd"]);
  expect(raw().smart.budget).not.toHaveProperty("weeklyUsd");
});

test("a budget change reaches a running host at once", async () => {
  const got: unknown[] = [];
  host = serveHost({ handlers: { "budget.state": (a: unknown) => (got.push(a), { accepted: true as const }) }, log: () => {} });
  expect((await cli(["set", "smart.budget.dailyUsd", "30", "--json"])).json).toMatchObject({ hostNotified: true });
  expect(got).toHaveLength(1);
  host.stop();
  host = null;
  expect((await cli(["set", "smart.budget.dailyUsd", "31", "--json"])).json).toMatchObject({ hostNotified: false });
});

test("a bad value or key changes nothing, exits 2 and names the correct command", async () => {
  for (const [k, v] of [["hostMaxManagers", "99"], ["hostMaxManagers", "two"], ["smart.routing", "fast"], ["storePromptText", "maybe"], ["smart.budget.dailyUsd", "0"], ["dashboardPort", "70000"], ["allowedOrigins", "ftp://x"]] as const) {
    const r = await cli(["set", k, v]);
    expect([k, v, r.code]).toEqual([k, v, 2]);
    expect(r.text).toContain(`claude-manager config get ${k}`);
  }
  expect(await cli(["get", "routing"])).toMatchObject({ code: 2, text: expect.stringContaining("smart.routing") });
  expect(await cli(["set", "hostMaxManagers"])).toMatchObject({ code: 2, text: expect.stringContaining("config set hostMaxManagers <1 to 16>") });
  expect((await cli(["set", "nope", "1", "--json"])).json).toMatchObject({ ok: false });
  expect(existsSync(configPath())).toBe(false);
});

test("--dry-run shows from and to and writes nothing", async () => {
  expect((await cli(["set", "tiers.work", "claude-x", "--dry-run", "--json"])).json).toMatchObject({ dryRun: true, to: "claude-x" });
  expect((await cli(["reset", "hostMaxManagers", "--dry-run"])).text).toContain("dry run");
  expect(existsSync(configPath())).toBe(false);
});

test("an agent session can't open the dashboard or set a program to run; the owner's terminal can", async () => {
  const env = { CLAUDE_CODE_SESSION_ID: "s-1" };
  for (const [k, v] of [["dashboardHost", "0.0.0.0"], ["allowedHosts", "x"], ["allowedOrigins", "https://x"], ["notifyCommand", "sh,-c,x"], ["terminalInput", "paired"]] as const) {
    const r = await cli(["set", k, v], env);
    expect([k, r.code]).toEqual([k, 1]);
    expect(r.text).toContain("Ask the owner to run: claude-manager config set");
  }
  expect(existsSync(configPath())).toBe(false);
  expect((await cli(["set", "dashboardHost", "0.0.0.0"])).code).toBe(0);
  expect(await cli(["reset", "dashboardHost"], env)).toMatchObject({ code: 1 });
  expect(raw().dashboardHost).toBe("0.0.0.0");
});

test("a manager's change is in the audit; an edit by hand of another key stays", async () => {
  mkdirSync(dirname(configPath()), { recursive: true });
  writeFileSync(configPath(), JSON.stringify({ crashMaxResumes: 5 }));
  await cli(["set", "hostMaxManagers", "6"], { CLAUDE_CODE_SESSION_ID: "s-1" });
  await cli(["set", "smart.routing", "off"], { CLAUDE_CODE_SESSION_ID: "s-1" });
  const rules = readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l).rule);
  expect(rules).toEqual(["manager-change:config.hostMaxManagers", "manager-change:budget.set"]);
  expect(raw().crashMaxResumes).toBe(5);
});

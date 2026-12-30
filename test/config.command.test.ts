import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runConfig } from "../src/commands/config.command.ts";
import { FIXED_KEYS, MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { smartDefaults, smartSettings } from "../src/config/config.smart.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { CONFIG_ELSEWHERE, SETTINGS } from "../src/control/config.settings.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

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
const AUTO = MANAGERS_DEFAULTS.hostMaxManagers; // follows the machine
const raw = () => (existsSync(configPath()) ? JSON.parse(readFileSync(configPath(), "utf8")) : {});

test("the table has every field of config.json, or says which command sets it", async () => {
  const keys = [...Object.keys(MANAGERS_DEFAULTS).filter((k) => !(FIXED_KEYS as readonly string[]).includes(k)), ...Object.keys(smartDefaults()).map((k) => `smart.${k}`)];
  const own = [...Object.keys(await loadConfig()), "dashboardPrivacy", "hiddenProjects", "policy", "smart", "roleOverrides"];
  const listed = (k: string) => k in CONFIG_ELSEWHERE || SETTINGS.some((s) => s.key === k || s.key.startsWith(`${k}.`));
  // budgetOverride is today's "+$5", set by `budget add`.
  expect([...keys, ...own].filter((k) => k !== "smart.budgetOverride" && !listed(k))).toEqual([]);
});

test("list and get give value, allowed values, default, meaning and when it applies", async () => {
  const { json } = await cli(["list", "--json"]);
  expect(json.settings).toHaveLength(SETTINGS.length);
  for (const s of json.settings) expect([s.key, !!s.summary && !!s.allowed && !!s.applies && s.default !== undefined]).toEqual([s.key, true]);
  expect((await cli(["get", "hostMaxManagers", "--json"])).json).toMatchObject({ ok: true, setting: { value: AUTO, default: AUTO, allowed: "1 to 16", type: "int" } });
  expect((await cli(["get", "smart.routing"])).text).toContain("auto|saver|off");
});

test("every default reads back as the default on a fresh install", async () => {
  const c = await loadConfig();
  for (const s of SETTINGS) expect([s.key, s.get(c)]).toEqual([s.key, s.default]);
});

test("set writes a plain key, reset removes it, and both report from and to", async () => {
  expect((await cli(["set", "hostMaxManagers", "15", "--json"])).json).toMatchObject({ ok: true, from: AUTO, to: 15, changed: true, applies: "host restart" });
  expect(raw().hostMaxManagers).toBe(15);
  expect((await cli(["reset", "hostMaxManagers", "--json"])).json).toMatchObject({ from: 15, to: AUTO });
  expect(raw()).not.toHaveProperty("hostMaxManagers");
  await cli(["set", "storePromptText", "off"]);
  expect(raw().storePromptText).toBe(false);
  expect((await cli(["set", "logDetail", "basic", "--json"])).json).toMatchObject({ from: "full", to: "basic", applies: "now" });
  expect(raw().logDetail).toBe("basic");
  expect((await cli(["set", "logDetail", "everything"])).code).not.toBe(0);
});

test("shortcuts: a readable key is stored, a broken or unknown one is refused with the reason, one already in the file does no harm", async () => {
  expect((await cli(["set", "shortcuts", "notes=Alt+Shift+KeyX"])).code).toBe(0);
  expect(raw().shortcuts).toEqual(["notes=Alt+Shift+KeyX"]);
  for (const bad of ["notes", "nope=Alt+KeyX", "notes=Alt+", "notes=KeyX"]) {
    const r = await cli(["set", "shortcuts", bad]);
    expect([bad, r.code, r.text.startsWith("shortcuts: ")]).toEqual([bad, 2, true]);
  }
  expect(raw().shortcuts).toEqual(["notes=Alt+Shift+KeyX"]);
  writeFileSync(configPath(), JSON.stringify({ shortcuts: ["nope=Alt+KeyX"] }));
  expect((await cli(["list"])).code).toBe(0);
});

test("logDetail is owner-only: a host session or any Claude Code session can't lower the audit trail", async () => {
  for (const env of [{ CLAUDE_MANAGER_HOST_SESSION: "m1" }, { CLAUDECODE: "1" }]) {
    for (const args of [["set", "logDetail", "off"], ["set", "logDetail", "off", "--dry-run"], ["reset", "logDetail"]]) {
      const r = await cli(args, env);
      expect([r.code, r.text]).toEqual([1, "logDetail is owner-only: the owner sets it on the dashboard, or with config set in their own terminal (not an agent session)"]);
    }
  }
  expect(raw()).not.toHaveProperty("logDetail");
});

test("config set pins a tier to a former default; reset makes it follow the newest again", async () => {
  await cli(["set", "tiers.think", "claude-opus-5-5"]);
  expect(raw()).toMatchObject({ tiers: { think: "claude-opus-5-5" }, tiersPinned: ["think"] });
  expect((await cli(["get", "tiers.think", "--json"])).json).toMatchObject({ setting: { value: "claude-opus-5-5" } });
  await cli(["reset", "tiers.think"]);
  expect(raw()).not.toHaveProperty("tiersPinned");
  expect(raw()).not.toHaveProperty("tiers");
});

test("tiers, routing and budget go through the page's operations", async () => {
  await cli(["set", "tiers.basic", "claude-haiku-5"]);
  await cli(["set", "smart.routing", "saver"]);
  await cli(["set", "smart.budget.weeklyUsd", "99.5"]);
  const c = raw();
  expect([c.tiers.basic, c.smart.routing, c.smart.budget.weeklyUsd]).toEqual(["claude-haiku-5", "saver", 99.5]);
  await cli(["reset", "smart.budget.weeklyUsd"]);
  expect(raw().smart.budget).not.toHaveProperty("weeklyUsd");
});

test("a saved budget choice never changes meaning: clearing and resetting remove the key, never enable, never save the default", async () => {
  const save = (smart: unknown) => { mkdirSync(dirname(configPath()), { recursive: true }); writeFileSync(configPath(), JSON.stringify({ smart })); };
  const saved = () => raw().smart?.budget ?? {};
  const now = async () => smartSettings(await loadConfig()).settings.budget;
  // (a) saved off, weekly cleared: still off, by set none and by reset
  for (const args of [["set", "smart.budget.weeklyUsd", "none"], ["reset", "smart.budget.weeklyUsd"]]) {
    save({ budget: { enabled: false, weeklyUsd: 60 } });
    await cli(args);
    expect(saved()).toEqual({ enabled: false });
  }
  // (b) reset dailyUsd on a fresh install: nothing saved, nothing pauses; over a saved limit the key goes
  save({});
  expect((await cli(["reset", "smart.budget.dailyUsd"])).code).toBe(0);
  expect([saved(), (await now()).enabled]).toEqual([{}, false]);
  save({ budget: { dailyUsd: 10 } });
  expect((await cli(["reset", "smart.budget.dailyUsd", "--json"])).json).toMatchObject({ from: 10, to: 20, changed: true });
  expect([saved(), (await now()).enabled]).toEqual([{}, false]);
  // (c) reset enabled: the key goes, it is not saved as false (that would switch per-manager limits off too)
  for (const enabled of [true, false]) {
    save({ budget: { enabled, perManager: {} } });
    await cli(["reset", "smart.budget.enabled"]);
    expect(saved()).toEqual({ perManager: {} });
  }
  save({ budget: "x" }); // hand-broken: a dry run still answers
  expect((await cli(["reset", "smart.budget.dailyUsd", "--dry-run"])).code).toBe(0);
  // (d) enabled set to false with no key saved: saved, although it reads as false already
  save({});
  expect((await cli(["set", "smart.budget.enabled", "false", "--json"])).json).toMatchObject({ changed: true, to: false });
  expect(saved()).toEqual({ enabled: false });
  expect((await cli(["set", "smart.budget.enabled", "false", "--json"])).json).toMatchObject({ changed: false });
  // a reset of routing and the guard removes those keys too
  save({ routing: "off", planGuard: false });
  for (const k of ["smart.routing", "smart.planGuard"]) expect((await cli(["reset", k])).code).toBe(0);
  expect(raw().smart).toEqual({});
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

test("an agent session changes the access settings too; each change is one notice", async () => {
  const env = { CLAUDE_CODE_SESSION_ID: "s-1" };
  const all = [["dashboardHost", "0.0.0.0"], ["allowedHosts", "x"], ["allowedOrigins", "https://x"], ["terminalInput", "paired"]] as const;
  for (const [k, v] of all) expect([k, (await cli(["set", k, v], env)).code]).toEqual([k, 0]);
  expect(raw().dashboardHost).toBe("0.0.0.0");
  const rules = readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l).rule);
  expect(rules).toEqual(all.map(([k]) => `manager-change:config.${k}`));
});

test("notifyCommand runs a program, so it is owner-only like logDetail; the owner's terminal sets it", async () => {
  const refused = await cli(["set", "notifyCommand", "sh,-c,x"], { CLAUDE_CODE_SESSION_ID: "s-1" });
  expect([refused.code, refused.text]).toEqual([1, "notifyCommand is owner-only: the owner sets it on the dashboard, or with config set in their own terminal (not an agent session)"]);
  expect(raw()).not.toHaveProperty("notifyCommand");
  expect((await cli(["set", "notifyCommand", "notify-send,done"])).code).toBe(0);
  expect(raw().notifyCommand).toEqual(["notify-send", "done"]);
});

test("dashboardHost and allowedHosts take only a host name or an IP address", async () => {
  for (const [k, v] of [["dashboardHost", "http://evil"], ["dashboardHost", "a b"], ["allowedHosts", "*.x.com"], ["allowedHosts", "x/y"], ["allowedHosts", "h:99999"]] as const) {
    expect([k, v, (await cli(["set", k, v])).code]).toEqual([k, v, 2]);
  }
  for (const [k, v] of [["dashboardHost", "0.0.0.0"], ["dashboardHost", "::"], ["dashboardHost", "my-mac.local"], ["allowedHosts", "proxy.example.com:8443,[::1]"]] as const) {
    expect([k, v, (await cli(["set", k, v])).code]).toEqual([k, v, 0]);
  }
});

test("a manager's change is in the audit; an edit by hand of another key stays", async () => {
  mkdirSync(dirname(configPath()), { recursive: true });
  writeFileSync(configPath(), JSON.stringify({ brainMirrorToAutoMemory: false }));
  await cli(["set", "hostMaxManagers", "6"], { CLAUDE_CODE_SESSION_ID: "s-1" });
  await cli(["set", "smart.routing", "off"], { CLAUDE_CODE_SESSION_ID: "s-1" });
  const rules = readFileSync(policyAuditFilePath(), "utf8").trim().split("\n").map((l) => JSON.parse(l).rule);
  expect(rules).toEqual(["manager-change:config.hostMaxManagers", "manager-change:budget.set"]);
  expect(raw().brainMirrorToAutoMemory).toBe(false);
});

// A #!/bin/sh fake and /bin/echo; the Windows resolver rules are in windows.spawn.test.ts.
posixOnly("a #!/bin/sh fake claude").test("claudePath: set runs <path> --version first and refuses what is not Claude Code; reset goes back to automatic", async () => {
  const bin = `${process.env.HOME}/cc/claude`;
  mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(bin, "#!/bin/sh\necho '2.1.336 (Claude Code)'\n", { mode: 0o755 }); // test-only fake Claude Code
  const bad = await cli(["set", "claudePath", "/bin/echo"]);
  expect(bad.code).toBe(1);
  expect(bad.text).toContain("is not Claude Code");
  expect(raw()).not.toHaveProperty("claudePath");
  expect((await cli(["set", "claudePath", bin, "--json"])).json).toMatchObject({ ok: true, from: null, to: bin, changed: true });
  expect(raw().claudePath).toBe(bin);
  expect((await cli(["reset", "claudePath", "--json"])).json).toMatchObject({ from: bin, to: null });
  expect(raw()).not.toHaveProperty("claudePath");
  // Inside a host session (a manager's shell), or any Claude Code session, it is refused.
  for (const env of [{ CLAUDE_MANAGER_HOST_SESSION: "m1" }, { CLAUDECODE: "1" }]) {
    const r = await cli(["set", "claudePath", bin], env);
    expect([r.code, r.text]).toEqual([1, expect.stringContaining("claudePath is owner-only")]);
  }
  expect(raw()).not.toHaveProperty("claudePath");
});

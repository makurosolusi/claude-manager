import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkInstalls, reinstall } from "../src/commands/doctor.command.ts";
import { checkHost } from "../src/commands/doctor.host.ts";
import { checkLocalIgnored } from "../src/commands/doctor.policy.ts";
import { checkQaBrowsers, stopQaBrowsers } from "../src/commands/doctor.qa.ts";
import { checkRouting } from "../src/commands/doctor.routing.ts";
import { tryFix } from "../src/commands/doctor.types.ts";
import type { Config } from "../src/config/config.store.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { hostPidPath } from "../src/host/host.paths.ts";
import { ensureHostDir } from "../src/host/host.paths.ts";
import { loadManifest } from "../src/install/install.manifest.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { liveBinPath, promoteBinary } from "../src/install/live.binary.ts";
import type { ProcRow } from "../src/server/machine.types.ts";
import { useTempHome } from "./test.home.ts";
import { scriptBin } from "./test.platform.ts";

const ctx = useTempHome();
const warn = { ok: "warn" as const, label: "problem. Fix: run \"x\"" };

test("tryFix: no fixer keeps the warning; success reports fixed; failure keeps the warning with the reason", async () => {
  expect(await tryFix(warn, "did it")).toBe(warn);
  expect(await tryFix(warn, "did it", () => {})).toEqual({ ok: true, label: "fixed: did it" });
  const failed = await tryFix(warn, "did it", () => { throw new Error("disk full"); });
  expect(failed).toEqual({ ok: "warn", label: `${warn.label} (automatic fix failed: disk full)` });
});

test("gitignore: the entry is appended to the repo's .gitignore and reported fixed; without fix it stays a warning", async () => {
  const repo = join(ctx.home, "repo");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  Bun.spawnSync(["git", "init", "-q", repo]);
  writeFileSync(join(repo, ".gitignore"), "node_modules"); // no final newline: the entry must land on its own line
  const settings = join(repo, ".claude", "settings.local.json");
  expect((await checkLocalIgnored(settings, false))[0]).toMatchObject({ ok: "warn" });
  expect(await checkLocalIgnored(settings, true)).toEqual([{ ok: true, label: `fixed: added .claude/settings.local.json to ${join(repo, ".gitignore")}` }]);
  expect(readFileSync(join(repo, ".gitignore"), "utf8")).toBe("node_modules\n.claude/settings.local.json\n");
  expect(await checkLocalIgnored(settings, true)).toEqual([{ ok: true, label: `${settings} is gitignored` }]);
});

test("stale host.pid is removed and reported; without fix it stays a warning", async () => {
  const dead = Bun.spawnSync(["true"]).pid;
  ensureHostDir();
  writeFileSync(hostPidPath(), `${dead}\n`);
  expect((await checkHost({} as Config)).some((c) => c.ok === "warn" && c.label.includes("stale host.pid"))).toBe(true);
  expect(existsSync(hostPidPath())).toBe(true);
  const fixed = await checkHost({} as Config, true);
  expect(fixed.map((c) => c.label)).toContain(`fixed: removed stale host.pid (pid ${dead} is gone)`);
  expect(existsSync(hostPidPath())).toBe(false);
});

const unmapTiers = async () => {
  const target = resolveTarget("user");
  await install(target, await loadConfig(), {});
  const settings = JSON.parse(readFileSync(target.settingsPath, "utf8"));
  delete settings.env;
  writeFileSync(target.settingsPath, JSON.stringify(settings));
  return { target, installs: Object.values((await loadManifest()).installs) };
};

test("unmapped tiers: the repair runs and is reported fixed", async () => {
  const { target, installs } = await unmapTiers();
  let ran = 0;
  const out = await checkRouting(installs, [], {}, ctx.home, () => { ran++; });
  expect(ran).toBe(1);
  expect(out).toEqual([{ ok: true, label: `fixed: mapped ANTHROPIC_DEFAULT_OPUS_MODEL, ANTHROPIC_DEFAULT_SONNET_MODEL, ANTHROPIC_DEFAULT_HAIKU_MODEL in ${target.settingsPath}` }]);
});

test("unmapped tiers: the real install refuses to overwrite a key the owner removed; the warning stays with that reason", async () => {
  const { installs } = await unmapTiers();
  const out = await checkRouting(installs, [], {}, ctx.home, reinstall());
  expect(out[0]).toMatchObject({ ok: "warn" });
  expect(out[0]!.label).toContain("(automatic fix failed: these files exist and are not managed by claude-manager (or were edited)");
});

test("lifecycle hooks on another binary are re-pointed at the live one and reported fixed", async () => {
  const bin = (name: string, v: string) => {
    const path = join(ctx.home, "build", name, "claude-manager");
    mkdirSync(join(path, ".."), { recursive: true });
    return scriptBin(path, `console.log(${JSON.stringify(v)});\n`);
  };
  const old = await bin("old", "1.0.0");
  const target = resolveTarget("user");
  await install(target, await loadConfig(), { execPath: old });
  await promoteBinary(await bin("fresh", "1.1.0"));
  const lifecycle = (checks: Awaited<ReturnType<typeof checkInstalls>>) => checks.filter((c) => c.label.includes("lifecycle hooks") || c.label.startsWith("fixed:"));
  expect(lifecycle(await checkInstalls())[0]).toMatchObject({ ok: "warn" });
  expect(lifecycle(await checkInstalls(reinstall))).toEqual([{ ok: true, label: `fixed: pointed the lifecycle hooks in ${target.settingsPath} at the live binary` }]);
  expect(lifecycle(await checkInstalls())).toEqual([]);
  expect(readFileSync(target.settingsPath, "utf8")).toContain(liveBinPath().replace(/\\/g, "\\\\"));
});

const row = (pid: number): ProcRow => ({ pid, ppid: 1, cls: "chrome-headless", label: "QA", rssMb: 1, cpu: 0, ageSec: 9999, startedAt: new Date().toISOString(), managerId: null, tty: false, killable: true, why: "" });
const QA_CHROME = "/Applications/Google Chrome --headless --remote-debugging-port=9477 --user-data-dir=/tmp/qa-profile";
const psRows = [{ pid: 100, ppid: 1, etimeSec: 9999, rssKb: 1, cpu: 0, command: QA_CHROME }];
const ctxQa = { selfPid: 10, selfPpid: 9, hostPid: null, records: [], dashboards: [], liveBin: null, tmpDirs: ["/tmp"], now: Date.now() } as never;

test("QA browsers: stopped by pid and reported; a failed stop keeps the warning with the reason", async () => {
  const scan = async () => ({ supported: true, rows: psRows as never });
  let stopped: number[] = [];
  const out = await checkQaBrowsers(scan, ctxQa, async (pids) => { stopped = pids; });
  if (out[0]?.ok === "warn") throw new Error(`QA browser fixture was not classified: ${out[0].label}`);
  expect(stopped).toEqual([100]);
  expect(out[0]!.label).toBe("fixed: stopped 1 leftover QA browser (pid 100)");
  const failed = await checkQaBrowsers(scan, ctxQa, async () => { throw new Error("pid 100 can't be stopped"); });
  expect(failed[0]).toMatchObject({ ok: "warn" });
  expect(failed[0]!.label).toEndWith("(automatic fix failed: pid 100 can't be stopped)");
});

test("stopQaBrowsers signals only the given pid (SIGTERM), never a group, and throws on a refusal", async () => {
  const sent: Array<[number, string]> = [];
  const live = [row(100)];
  const scan = async () => live;
  await stopQaBrowsers([100], { scan, signal: (pid, sig) => { sent.push([pid, sig]); live.length = 0; }, sleep: async () => {}, log: () => {} });
  expect(sent).toEqual([[100, "SIGTERM"]]);
  await expect(stopQaBrowsers([100], { scan: async () => [{ ...row(100), killable: false, why: "not ours" }], signal: () => { throw new Error("must not signal"); }, log: () => {} })).rejects.toThrow("not ours");
});

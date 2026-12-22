import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkPolicy, runnableProblem } from "../src/commands/doctor.policy.ts";
import { checkSleep } from "../src/commands/doctor.sleep.ts";
import { type Config, loadConfig } from "../src/config/config.store.ts";
import { clockOf } from "../src/policy/policy.sleep.ts";
import type { PolicyRecord } from "../src/install/install.manifest.ts";
import { wrapHook } from "../src/install/hook.command.form.ts";
import { liveBinPath } from "../src/install/live.binary.ts";
import { effectivePolicy, matrixOf } from "../src/policy/policy.effective.ts";
import { DEV_POLICY_ENV, HOOK_MATCHER } from "../src/policy/policy.hook.ts";
import pkg from "../package.json" with { type: "json" };
import { sha256 } from "../src/storage/json.file.ts";
import { useTempHome } from "./test.home.ts";
import { isWin, posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
const settingsOf = () => join(ctx.claude, "settings.json");
const write = (path: string, data: unknown) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data));
};

function hookGroup(command: string) {
  return { matcher: HOOK_MATCHER, hooks: [{ type: "command", ...wrapHook(command, ["hook", "pre-tool-use"]), timeout: 5 }] };
}

function lockGroup(command: string) {
  return { hooks: [{ type: "command", ...wrapHook(command, ["hook", "message-lock"]), timeout: 5 }] };
}

/** A healthy PreToolUse list: the main policy group plus the always-on message-lock group. */
const locked = (g: unknown) => [g, lockGroup(liveBinPath())];

/** A snapshot as compileSnapshot stamps it; `more` overrides fields. */
const snapshotOf = (config: Config, matrix: unknown, more: Record<string, unknown> = {}) => ({
  version: 3, protect: "ask",compiledBy: pkg.version, configSha: sha256(JSON.stringify(config.policy ?? null)), matrix, testCommands: [],
  delegate: { caps: [], maxTtlMin: 120 }, ...more,
});

/** A healthy applied policy: runnable binary, matching hook, current snapshot. */
async function setup(extra: Record<string, unknown> = {}) {
  const bin = liveBinPath();
  write(bin, "#!/bin/sh\n");
  chmodSync(bin, 0o755);
  const group = hookGroup(bin);
  const rec: PolicyRecord = {
    settingsPath: settingsOf(),
    entries: [{ list: "permissions.ask", value: "Bash(git push *)" }],
    hook: { group },
    keys: {},
    compiledPath: join(ctx.app, "policy.compiled.json"),
    appliedAt: "",
  };
  write(settingsOf(), { permissions: { ask: ["Bash(git push *)"] }, hooks: { PreToolUse: locked(group) }, ...extra });
  const config = await loadConfig();
  const matrix = matrixOf(effectivePolicy(config));
  write(rec.compiledPath, snapshotOf(config, matrix));
  return { rec, config, bin, matrix };
}

const run = async (s: Awaited<ReturnType<typeof setup>>) => checkPolicy(s.config, manifestOf(s.rec), { cwd: ctx.home, managed: [] });
const manifestOf = (policy?: PolicyRecord) => ({ installs: {}, policy });
const labels = (cs: { label: string }[]) => cs.map((c) => c.label).join("\n");

test("no policy: one line, no warning", async () => {
  const cs = await checkPolicy(await loadConfig(), manifestOf(), { cwd: ctx.home, managed: [] });
  expect(cs.map((c) => c.ok)).toEqual([true]);
});

test("healthy policy: every check passes", async () => {
  const cs = await run(await setup());
  expect(cs.map((c) => c.ok)).toEqual([true, true]);
});

test("a snapshot compiled by another version fails with the install fix", async () => {
  const s = await setup();
  write(s.rec.compiledPath, snapshotOf(s.config, s.matrix, { compiledBy: "0.0.1" }));
  expect((await run(s)).find((x) => x.label.startsWith("policy compiled by"))).toEqual({
    ok: false, label: `policy compiled by 0.0.1, binary is ${pkg.version}: Fix: run "claude-manager install"`,
  });
});

test("a snapshot from another config (configSha) is stale", async () => {
  const s = await setup();
  write(s.rec.compiledPath, snapshotOf(s.config, s.matrix, { configSha: "0".repeat(64) }));
  expect((await run(s)).find((x) => x.label.includes("stale"))?.ok).toBe(false);
});

test("hook group missing from settings fails", async () => {
  const s = await setup();
  write(settingsOf(), { permissions: { ask: ["Bash(git push *)"] } });
  const cs = await run(s);
  expect(cs.find((c) => c.label.includes("hook missing"))?.ok).toBe(false);
});

test("hook edited (args changed) fails", async () => {
  const s = await setup();
  const edited = hookGroup(s.bin);
  edited.matcher = "*";
  write(settingsOf(), { permissions: { ask: ["Bash(git push *)"] }, hooks: { PreToolUse: locked(edited) } });
  const c = (await run(s)).find((x) => x.label.includes("edited"));
  expect(c?.ok).toBe(false);
});

test("hook binary path gone fails", async () => {
  const s = await setup();
  const gone = join(ctx.home, "moved", "claude-manager");
  const group = hookGroup(gone);
  s.rec.hook = { group };
  write(settingsOf(), { hooks: { PreToolUse: locked(group) } });
  const c = (await run(s)).find((x) => x.label.includes("no longer exists"));
  expect(c?.ok).toBe(false);
});

posixOnly("the exec bit").test("hook binary not executable fails", async () => {
  const s = await setup();
  chmodSync(s.bin, 0o644);
  expect((await run(s)).find((x) => x.label.includes("not executable"))?.ok).toBe(false);
});

test("Windows (injected): no exec bit there, so an existing .exe is runnable and anything else is not", async () => {
  const s = await setup();
  chmodSync(s.bin, 0o644);
  if (!isWin) expect(runnableProblem(s.bin)).toBe("is not executable"); // the exec bit: POSIX only
  expect(runnableProblem("C:\\x\\claude-manager.EXE", "win32")).toBeUndefined();
  expect(runnableProblem(s.bin.replace(/\.exe$/i, ""), "win32")).toBe("is not a .exe");
});

test("a hook on the live binary is ok; one on any other binary (a dist build) warns with the install fix", async () => {
  const s = await setup();
  expect((await run(s))[0]).toEqual({ ok: true, label: expect.stringContaining("live binary") });
  const dist = join(ctx.home, "repo", "dist", `claude-manager${isWin ? ".exe" : ""}`);
  write(dist, "#!/bin/sh\n");
  chmodSync(dist, 0o755);
  const group = hookGroup(dist);
  s.rec.hook = { group };
  write(settingsOf(), { permissions: { ask: ["Bash(git push *)"] }, hooks: { PreToolUse: locked(group) } });
  expect((await run(s))[0]).toEqual({ ok: "warn", label: expect.stringContaining('Fix: run "claude-manager install"') });
});

test("a hook still in the 2.2.0 form warns with the install fix", async () => {
  const s = await setup();
  const group = { ...hookGroup(s.bin), hooks: [{ type: "command", command: s.bin, args: ["hook", "pre-tool-use"], timeout: 5 }] };
  s.rec.hook = { group };
  write(settingsOf(), { permissions: { ask: ["Bash(git push *)"] }, hooks: { PreToolUse: locked(group) } });
  expect((await run(s))[0]).toEqual({ ok: "warn", label: expect.stringContaining("without its environment guard") });
});

test("a live binary of another version adds an info line", async () => {
  const s = await setup();
  write(join(ctx.app, "bin", "live.json"), { version: "0.0.1", sha256: "x", from: "/x", at: "2026-11-28T00:00:00.000Z" });
  expect((await run(s)).find((x) => x.label.startsWith("live binary is 0.0.1"))?.ok).toBe(true);
});

test("unparseable settings file fails with the parse error", async () => {
  const s = await setup();
  write(settingsOf(), "{ nope");
  const cs = await run(s);
  expect(cs[0]!.ok).toBe(false);
  expect(cs[0]!.label).toContain("cannot parse");
});

test("snapshot missing, invalid and stale all fail; current is ok", async () => {
  const s = await setup();
  writeFileSync(s.rec.compiledPath, "{bad");
  expect((await run(s)).find((x) => x.label.includes("invalid"))?.ok).toBe(false);
  write(s.rec.compiledPath, snapshotOf(s.config, { ...s.matrix, coder: { ...s.matrix.coder!, edit: "deny" } }));
  expect((await run(s)).find((x) => x.label.includes("stale"))?.ok).toBe(false);
  await Bun.file(s.rec.compiledPath).delete();
  expect((await run(s)).find((x) => x.label.includes("missing") && x.label.includes("snapshot"))?.ok).toBe(false);
});

test("never nags about the owner's mode or that protection is off", async () => {
  const s = await setup({ permissions: { defaultMode: "bypassPermissions", deny: ["Edit"] } });
  const cs = await run(s);
  expect(cs.map((c) => c.ok)).toEqual([true, true]);
  expect(labels(cs)).not.toMatch(/bypass|protect/i);
});

test("managed settings: absent is silent, present warns softly, blocking hooks fails", async () => {
  const s = await setup();
  const managed = join(ctx.home, "managed-settings.json");
  const missing = await checkPolicy(s.config, manifestOf(s.rec), { cwd: ctx.home, managed: [managed] });
  expect(missing).toHaveLength(2);
  write(managed, { model: "x" });
  const soft = (await checkPolicy(s.config, manifestOf(s.rec), { cwd: ctx.home, managed: [managed] })).at(-1)!;
  expect(soft.ok).toBe("warn");
  write(managed, { allowManagedHooksOnly: true });
  const hard = (await checkPolicy(s.config, manifestOf(s.rec), { cwd: ctx.home, managed: [managed] })).at(-1)!;
  expect(hard.ok).toBe(false);
  expect(hard.label).toContain("allowManagedHooksOnly");
});

/** Runs `fn` with no dev opt-in (bun test sets NODE_ENV=test, which counts as one). */
async function withoutDevOptIn<T>(fn: () => Promise<T>): Promise<T> {
  const saved = { node: process.env.NODE_ENV, dev: process.env[DEV_POLICY_ENV] };
  delete process.env.NODE_ENV;
  delete process.env[DEV_POLICY_ENV];
  try {
    return await fn();
  } finally {
    process.env.NODE_ENV = saved.node;
    if (saved.dev !== undefined) process.env[DEV_POLICY_ENV] = saved.dev;
  }
}

test("a source-run hook fails (workers can edit the checkout); with the dev opt-in it only warns", async () => {
  const s = await setup();
  const script = join(ctx.home, "src", "cli.ts");
  write(script, "");
  const group = { ...hookGroup(s.bin), hooks: [{ type: "command", command: s.bin, args: ["--config=/dev/null", "--no-env-file", script, "hook", "pre-tool-use"], timeout: 5 }] };
  s.rec.hook = { group };
  write(settingsOf(), { permissions: { ask: ["Bash(git push *)"] }, hooks: { PreToolUse: locked(group) } });
  const strict = (await withoutDevOptIn(() => run(s))).find((x) => x.label.includes("source checkout"));
  expect(strict).toEqual({ ok: false, label: expect.stringContaining('Re-apply it from the installed binary. Fix: run "claude-manager install"') });
  expect((await run(s)).find((x) => x.label.includes("source checkout"))?.ok).toBe("warn");
});

test("an applied hook with an older matcher (no Read) fails as out of date", async () => {
  const s = await setup();
  const old = { ...hookGroup(s.bin), matcher: "Edit|Write|NotebookEdit|Bash|WebFetch|WebSearch|Agent|SendMessage|TaskStop|mcp__.*" };
  s.rec.hook = { group: old };
  write(settingsOf(), { permissions: { ask: ["Bash(git push *)"] }, hooks: { PreToolUse: locked(old) } });
  expect((await run(s)).find((x) => x.label.includes("matcher"))).toEqual({ ok: false, label: expect.stringContaining("out of date") });
});

test("project scope: settings.local.json not gitignored warns, ignored is ok, outside a repo is skipped", async () => {
  const s = await setup();
  const repo = join(ctx.home, "repo");
  const local = join(repo, ".claude", "settings.local.json");
  write(local, { permissions: { ask: ["Bash(git push *)"] }, hooks: { PreToolUse: locked(s.rec.hook!.group) } });
  s.rec.settingsPath = local;
  const gitCheck = async () => (await run(s)).find((x) => x.label.includes("gitignore"));
  expect(await gitCheck()).toEqual({ ok: true, label: expect.stringContaining("skipped the gitignore check") });
  await Bun.$`git init -q ${repo}`.quiet();
  expect(await gitCheck()).toEqual({ ok: "warn", label: expect.stringContaining("is not gitignored") });
  writeFileSync(join(repo, ".gitignore"), ".claude/settings.local.json\n");
  expect(await gitCheck()).toEqual({ ok: true, label: `${local} is gitignored` });
});

describe("sleep mode checks", () => {
  const NOW = new Date("2026-11-28T22:00:00.000Z");
  const untilOf = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
  const withSleep = (s: Awaited<ReturnType<typeof setup>>, hours: number): Config => ({
    ...s.config,
    policy: {
      enabled: true, protect: "ask", scope: "user", overrides: {},
      sleep: { since: untilOf(-1), until: untilOf(hours), projectDir: ctx.home, maxContinues: 10 },
    },
  } as Config);
  const sleepRun = (s: Awaited<ReturnType<typeof setup>>, hours: number, version: string | null) =>
    checkPolicy(withSleep(s, hours), manifestOf(s.rec), { cwd: ctx.home, managed: [], now: NOW, claudeVersion: async () => version });

  test("not asleep: no sleep lines at all", async () => {
    const s = await setup();
    expect(labels(await run(s))).not.toContain("sleep");
  });

  test("asleep: warns until HH:MM, and a new enough Claude Code is ok", async () => {
    const s = await setup();
    const cs = await sleepRun(s, 8, "2.1.319 (Claude Code)");
    expect(cs.find((c) => c.label.startsWith("sleep mode on until"))).toEqual({ ok: "warn", label: expect.stringContaining(clockOf(untilOf(8))) });
    expect(cs.find((c) => c.label.includes("supports denyInsteadOfPrompting"))?.ok).toBe(true);
  });

  test("the line says who is covered: the host's managers, or every session", async () => {
    const s = await setup();
    const line = async (scope: "managers" | "all", hours: number) => {
      const c = withSleep(s, hours);
      c.policy!.sleep!.scope = scope;
      return (await checkPolicy(c, manifestOf(s.rec), { cwd: ctx.home, managed: [], now: NOW, claudeVersion: async () => "2.2.0" })).find((x) => x.label.startsWith("sleep mode "))!.label;
    };
    expect(await line("all", 8)).toContain("every Claude Code session on this machine denies");
    expect(await line("managers", 8)).toContain("managers the host starts deny");
    expect(await line("managers", 8)).not.toContain("every Claude Code session");
    expect(await line("managers", -1)).toContain("managers the host starts are still denied prompts");
    expect(await line("all", -1)).toContain("prompts are still denied");
  });

  test("expired but not finalized: warns with the fix command", async () => {
    const s = await setup();
    const cs = await sleepRun(s, -0.5, "2.2.0");
    const warn = cs.find((c) => c.label.includes("prompts are still denied"));
    expect(warn?.ok).toBe("warn");
    expect(warn?.label).toEndWith('Fix: run "claude-manager sleep off"');
    expect(labels(cs)).not.toContain("sleep mode on until");
  });

  test("Claude Code older than 2.1.319 warns", async () => {
    const s = await setup();
    const warn = (await sleepRun(s, 8, "2.1.318")).find((c) => c.label.includes("needs Claude Code 2.1.319+"));
    expect(warn?.ok).toBe("warn");
    expect(warn?.label).toContain("older versions may hang on prompts while you sleep");
  });

  test("a sleep hook group missing or edited while asleep fails; intact passes", async () => {
    const s = await setup();
    const stop = { hooks: [{ type: "command", command: s.bin, args: ["hook", "sleep"], timeout: 5 }] };
    const rec: PolicyRecord = { ...s.rec, extraHooks: [{ event: "Stop", group: stop }] };
    const check = async () => (await checkSleep(withSleep(s, 8), { now: NOW, claudeVersion: async () => "2.2.0", rec })).find((c) => c.ok === false);
    write(settingsOf(), { hooks: { Stop: [stop] } });
    expect(await check()).toBeUndefined();
    write(settingsOf(), { hooks: { Stop: [{ hooks: [{ ...stop.hooks[0], timeout: 9 }] }] } });
    expect(labels([(await check())!])).toBe(
      `sleep hook missing or edited in ${settingsOf()}: prompts may hang while you sleep; turn sleep mode off and on again. Fix: run "claude-manager sleep off", then "claude-manager sleep on"`,
    );
    write(settingsOf(), {});
    expect((await check())?.label).toContain("sleep hook missing or edited");
  });

  test("unknown Claude Code version is a warn", async () => {
    const s = await setup();
    const warn = (await sleepRun(s, 8, null)).find((c) => c.label.includes("could not read the Claude Code version"));
    expect(warn?.ok).toBe("warn");
  });

  test("denyInsteadOfPrompting left on with no sleep: fails with sleep evidence, warns without, ok when absent or the owner's", async () => {
    const s = await setup();
    const stray = (rec: PolicyRecord, config: Config = s.config) => checkSleep(config, { rec });
    const hit = (cs: { ok: unknown; label: string }[]) => cs.find((c) => c.label.includes("denyInsteadOfPrompting"));
    const hooks = { PreToolUse: locked(s.rec.hook!.group) };
    const permissions = { ask: ["Bash(git push *)"], denyInsteadOfPrompting: true };
    // OK: key absent
    expect(hit(await stray(s.rec))).toBeUndefined();
    // warn: key on, no trace of sleep mode
    write(settingsOf(), { permissions, hooks });
    const warned = hit(await stray(s.rec));
    expect(warned?.ok).toBe("warn");
    expect(warned?.label).toBe(
      `permissions.denyInsteadOfPrompting is on in ${settingsOf()}: every prompt on this machine is denied instead of asked. Fix: remove it from ${settingsOf()} if you did not set it`,
    );
    // FAIL: a lastSleep in config
    const ended = { ...s.config, policy: { enabled: true, protect: "ask", scope: "user", overrides: {}, lastSleep: { since: untilOf(-9), until: untilOf(-1), projectDir: ctx.home, maxContinues: 10, endedAt: untilOf(-1), how: "off" } } } as Config;
    const failed = hit(await stray(s.rec, ended));
    expect(failed?.ok).toBe(false);
    expect(failed?.label).toBe(
      `permissions.denyInsteadOfPrompting is still on in ${settingsOf()} but sleep mode is off: every prompt on this machine is denied. Fix: remove the key from ${settingsOf()}, or run "claude-manager sleep on", then "claude-manager sleep off"`,
    );
    // FAIL: a hook sleep group still in the settings file
    const sleepGroup = { hooks: [{ type: "command", command: s.bin, args: ["hook", "sleep"], timeout: 5 }] };
    write(settingsOf(), { permissions, hooks: { ...hooks, Stop: [sleepGroup] } });
    expect(hit(await stray(s.rec))?.ok).toBe(false);
    // the owner's own key is never flagged
    const owned = { ...s.rec, keys: { "permissions.denyInsteadOfPrompting": { prev: true, written: true } } };
    expect(hit(await stray(owned, ended))).toBeUndefined();
  });
});

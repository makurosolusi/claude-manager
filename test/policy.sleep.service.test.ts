import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { type Config, configPath, loadConfig } from "../src/config/config.store.ts";
import { loadManifest } from "../src/install/install.manifest.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { applyPolicy, previewPolicy, sleepOff, sleepOn } from "../src/policy/policy.apply.ts";
import { DENY_INSTEAD_KEY, desiredSettings } from "../src/policy/policy.compile.ts";
import { claudeVersionAtLeast, HOOK_MATCHER, hookCommand, messageLockHook, SLEEP_HOOK_ARGS, sleepHooks } from "../src/policy/policy.hook.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import {
  clearSleep, finalizeExpiredSleep, setProtect, setSleep, setTestCommands,
} from "../src/policy/policy.service.ts";
import { disablePolicy } from "./policy.eval.fixture.ts";
import { SLEEP_DEFAULT_CONTINUES } from "../src/policy/policy.sleep.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
const HOUR = 3_600_000;
const settingsFile = () => join(ctx.claude, "settings.json");
const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : undefined);
const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const NO_MANAGED = { managed: [] as string[] }; // test-only: never read the machine's managed settings
const balanced = (c: Config) => setProtect(c, "ask");
const strict = (c: Config) => setProtect(c, "manager");
const inProject = (c: Config, projectDir: string) => setProtect(c, "ask", { scope: "project", projectDir });

/** A git root inside the temp HOME (realpath'd: macOS tmp lives under a /var symlink). */
function repo(): string {
  const dir = join(ctx.home, "repo");
  mkdirSync(join(dir, ".git"), { recursive: true });
  return realpathSync(dir);
}

const errorOf = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(CliError);
    return { reason: (err as CliError).reason, message: (err as CliError).message };
  }
  throw new Error("expected a CliError");
};

/** Install + apply `preset` at user scope; returns the settings bytes right after. */
async function enforced(preset: (c: Config) => Config = balanced): Promise<string> {
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy(preset);
  return readFileSync(settingsFile(), "utf8");
}

describe("pure transforms", () => {
  const now = new Date("2026-11-28T22:00:00.000Z");
  const dir = "/work/repo";

  test("sleep needs an enabled policy (409); a second sleep is a 409; with scope all a project scope moves to user and back", async () => {
    const base = await loadConfig();
    for (const config of [base, disablePolicy(balanced(base))]) {
      const err = await errorOf(() => setSleep(config, { projectDir: dir }, now));
      expect(err).toMatchObject({ reason: "conflict" });
      expect(err.message).toContain("not set up yet");
    }
    const asleep = setSleep(balanced(base), { projectDir: dir }, now);
    expect((await errorOf(() => setSleep(asleep, { projectDir: dir }, now))).message).toContain("sleep mode is already on until");
    const managers = setSleep(inProject(base, dir), { projectDir: dir }, now).policy!;
    expect(managers).toMatchObject({ scope: "project", projectDir: dir, sleep: { scope: "managers" } }); // nothing moves
    expect(managers.sleep).not.toHaveProperty("restore");
    const project = setSleep(inProject(base, dir), { projectDir: dir, scope: "all" }, now).policy!;
    expect(project).toMatchObject({ scope: "user", sleep: { restore: { scope: { projectDir: dir } } } });
    expect(project.projectDir).toBeUndefined();
    const woke = clearSleep({ ...base, policy: project }, "off", now).policy!;
    expect(woke).toMatchObject({ scope: "project", projectDir: dir });
    expect(woke.lastSleep).not.toHaveProperty("restore");
  });

  test("bad until, maxContinues or projectDir is a 400", async () => {
    const config = balanced(await loadConfig());
    for (const input of [
      { until: "25:00", projectDir: dir },
      { until: new Date(now.getTime() + 5 * 60_000).toISOString(), projectDir: dir },
      { maxContinues: 51, projectDir: dir },
      { projectDir: "relative/repo" },
      { projectDir: dir, scope: "everyone" as never },
    ]) expect((await errorOf(() => setSleep(config, input, now))).reason).toBe("invalid");
  });

  test("setSleep stores the window; defaults are 8 h and SLEEP_DEFAULT_CONTINUES", async () => {
    const next = setSleep(balanced(await loadConfig()), { projectDir: dir }, now);
    expect(next.policy!.sleep).toEqual({
      since: now.toISOString(), until: new Date(now.getTime() + 8 * HOUR).toISOString(), projectDir: dir, maxContinues: SLEEP_DEFAULT_CONTINUES, scope: "managers",
    });
    const until = new Date(now.getTime() + 2 * HOUR).toISOString();
    expect(setSleep(balanced(await loadConfig()), { until, maxContinues: 0, projectDir: dir }, now).policy!.sleep)
      .toMatchObject({ until, maxContinues: 0 });
  });

  test("clearSleep moves sleep to lastSleep; without a sleep it returns the config unchanged", async () => {
    const awake = balanced(await loadConfig());
    expect(clearSleep(awake, "off", now)).toBe(awake);
    const asleep = setSleep(awake, { projectDir: dir }, now);
    const later = new Date(now.getTime() + HOUR);
    const off = clearSleep(asleep, "off", later).policy!;
    expect(off.sleep).toBeUndefined();
    expect(off.lastSleep).toEqual({ ...asleep.policy!.sleep!, endedAt: later.toISOString(), how: "off" });
  });

  test("finalizeExpiredSleep: before until unchanged, at or after until → lastSleep how auto", async () => {
    const asleep = setSleep(balanced(await loadConfig()), { projectDir: dir }, now);
    const until = new Date(asleep.policy!.sleep!.until);
    expect(finalizeExpiredSleep(asleep, new Date(until.getTime() - 1))).toBe(asleep);
    const done = finalizeExpiredSleep(asleep, until).policy!;
    expect(done.sleep).toBeUndefined();
    expect(done.lastSleep).toMatchObject({ how: "auto", endedAt: until.toISOString(), until: until.toISOString() });
  });

  test("sleep survives a mode change; disable ends it", async () => {
    const asleep = setSleep(balanced(await loadConfig()), { projectDir: dir }, now);
    expect(strict(asleep).policy!.sleep).toEqual(asleep.policy!.sleep);
    const off = disablePolicy(asleep).policy!;
    expect(off.enabled).toBe(false);
    expect(off.sleep).toBeUndefined();
    expect(off.lastSleep!.how).toBe("off");
  });

  test("assertPolicy validates stored sleep and lastSleep", async () => {
    const base = await loadConfig();
    const policy = setSleep(balanced(base), { projectDir: dir }, now).policy!;
    // A stored window stays valid long after `since` (checked against its own start).
    expect(() => setTestCommands({ ...base, policy }, null)).not.toThrow();
    const bad = (p: object) => errorOf(() => setTestCommands({ ...base, policy: { ...policy, ...p } as never }, null));
    expect((await bad({ sleep: { ...policy.sleep!, until: "soon" } })).reason).toBe("invalid");
    expect((await bad({ lastSleep: { ...policy.sleep!, endedAt: "x", how: "off" } })).reason).toBe("invalid");
    expect((await bad({ lastSleep: { ...policy.sleep!, endedAt: now.toISOString(), how: "nap" } })).reason).toBe("invalid");
  });
});

describe("compile", () => {
  test("with protection off, a scope all sleep adds only the hooks that continue and report: no deny key, no question guard", async () => {
    const base = setProtect(await loadConfig(), "off");
    expect(desiredSettings(base.policy!).extraHooks).toEqual([messageLockHook()]);
    const on = desiredSettings(setSleep(base, { projectDir: "/work/repo", scope: "all" }, new Date()).policy!);
    expect(on.keys).toEqual({});
    expect(on.extraHooks!.map((x) => x.event)).toEqual(["PreToolUse", "Stop", "SessionStart", "UserPromptSubmit"]);
  });

  test("desiredSettings adds the key and 4 sleep groups only while asleep with scope all; main group identical", async () => {
    const base = balanced(await loadConfig());
    const awake = base.policy!;
    const asleep = setSleep(base, { projectDir: "/work/repo", scope: "all" }, new Date()).policy!;
    const off = desiredSettings(awake), on = desiredSettings(asleep);
    expect(desiredSettings(setSleep(base, { projectDir: "/work/repo" }, new Date()).policy!)).toEqual(off); // managers: nothing
    expect(off.extraHooks!.map((x) => x.event)).toEqual(["PreToolUse", "UserPromptSubmit"]); // the lock group, then owner orders
    expect(off.entries).toEqual([]);
    expect(off.keys).toEqual({});
    expect(on.keys).toEqual({ [DENY_INSTEAD_KEY]: true });
    expect(JSON.stringify(on.hook)).toBe(JSON.stringify(off.hook));
    expect(on.extraHooks!.map((x) => [x.event, x.group.matcher])).toEqual([
      ["PreToolUse", undefined], ["UserPromptSubmit", undefined], ["PreToolUse", "^AskUserQuestion$"], ["Stop", undefined], ["SessionStart", undefined], ["UserPromptSubmit", undefined],
    ]);
    expect(on.extraHooks!.every((x) => !("matcher" in x.group) || x.event === "PreToolUse")).toBe(true);
  });

  // The /usr/bin/env exec form; Windows wraps the hook in cmd.exe instead (hook.command.form.test.ts).
  posixOnly("the /usr/bin/env hook form").test("sleep groups use the main hook's binary resolution: compiled binary → exec form `hook sleep`", () => {
    const form = { command: "/usr/bin/env", args: ["-u", "BUN_BE_BUN", "-u", "BUN_OPTIONS", "/opt/cm/claude-manager", "hook", "sleep"] };
    expect(hookCommand("/opt/cm/claude-manager", false, SLEEP_HOOK_ARGS)).toEqual(form);
    const h = { type: "command" as const, ...form, timeout: 5 };
    expect(sleepHooks("/opt/cm/claude-manager")).toEqual([
      { event: "PreToolUse", group: { matcher: "^AskUserQuestion$", hooks: [h] } },
      { event: "Stop", group: { hooks: [h] } },
      { event: "SessionStart", group: { hooks: [h] } },
      { event: "UserPromptSubmit", group: { hooks: [h] } },
    ]);
    // Source run (dev opt-in from useTempHome): same hardened bun flags as the main hook, different tail.
    const dev = hookCommand(process.execPath, false, SLEEP_HOOK_ARGS).args;
    expect(dev.slice(0, 2)).toEqual(hookCommand(process.execPath).args.slice(0, 2));
    expect(dev.slice(-2)).toEqual(["hook", "sleep"]);
  });
});

describe("sleepOn / sleepOff", () => {
  test("drift, managed block, not a git root and bad until are refused; nothing is written", async () => {
    const dir = repo();
    const bytes = await enforced();
    const cfg = read(configPath());

    const managed = join(ctx.home, "managed-settings.json");
    writeFileSync(managed, JSON.stringify({ disableAllHooks: true }));
    const blocked = await errorOf(() => sleepOn({ projectDir: dir }, { managed: [managed] }));
    expect(blocked).toMatchObject({ reason: "conflict" });
    expect(blocked.message).toContain("ask your administrator");

    expect((await errorOf(() => sleepOn({ projectDir: "relative/nope" }, NO_MANAGED))).reason).toBe("invalid");
    expect((await errorOf(() => sleepOn({ projectDir: dir, until: "25:00" }, NO_MANAGED))).reason).toBe("invalid");
    expect(read(settingsFile())).toBe(bytes);
    expect(read(configPath())).toBe(cfg);

    // Drift: the main hook group was removed by hand.
    const hand = json(settingsFile());
    delete hand.hooks;
    writeFileSync(settingsFile(), JSON.stringify(hand));
    const drift = await errorOf(() => sleepOn({ projectDir: dir }, NO_MANAGED));
    expect(drift).toMatchObject({ reason: "conflict" });
    expect(drift.message).toStartWith("policy is not enforced: policy hook missing");
    expect(drift.message).toContain('Run "claude-manager install"');
    expect(read(configPath())).toBe(cfg);
  });

  test("sleepOff with no sleep is a 409", async () => {
    await enforced();
    expect((await errorOf(() => sleepOff(NO_MANAGED))).reason).toBe("conflict"); // nothing to end
  });

  test("preview equals apply: the key and the 4 sleep groups land, the main group is untouched", async () => {
    const dir = repo();
    await enforced();
    const mainBefore = json(settingsFile()).hooks.PreToolUse[0];
    const now = new Date();
    const next = setSleep(await loadConfig(), { projectDir: dir, scope: "all" }, now);
    const preview = await previewPolicy(next);
    const result = await sleepOn({ projectDir: dir, scope: "all" }, { ...NO_MANAGED, now, expectedEtag: preview.etag });
    expect(result.plan.changes).toEqual(preview.changes);
    expect(json(policySnapshotPath())).toEqual(preview.snapshot!);

    const settings = json(settingsFile());
    expect(settings.permissions.denyInsteadOfPrompting).toBe(true);
    expect(settings.hooks.PreToolUse).toHaveLength(3);
    expect(settings.hooks.PreToolUse[0]).toEqual(mainBefore);
    expect(settings.hooks.PreToolUse[0].matcher).toBe(HOOK_MATCHER);
    expect(settings.hooks.PreToolUse[1].matcher).toBeUndefined(); // the message-lock group
    expect(settings.hooks.PreToolUse[2].matcher).toBe("^AskUserQuestion$");
    for (const event of ["Stop", "SessionStart", "UserPromptSubmit"]) {
      // install also adds a brain lifecycle group under Stop and SessionStart (different args), so pick the sleep one.
      const sleep = settings.hooks[event].filter((g: any) => g.hooks[0].args.slice(-2).join(" ") === "hook sleep");
      expect(sleep).toHaveLength(1);
      expect(sleep[0].matcher).toBeUndefined();
    }
    const adds = preview.changes.filter((c) => c.op === "add").map((c) => c.list);
    expect(adds.sort()).toEqual(["hooks.PreToolUse", "hooks.SessionStart", "hooks.Stop", "hooks.UserPromptSubmit"]);
    expect(preview.changes).toContainEqual({ path: settingsFile(), op: "set", list: DENY_INSTEAD_KEY, value: true });
    expect((await loadManifest()).policy!.extraHooks).toHaveLength(6);
    expect(result.config.policy!.sleep!.projectDir).toBe(dir);
  });

  test("snapshot carries the sleep window (no main row); dropped again on sleepOff", async () => {
    const dir = repo();
    await enforced();
    await sleepOn({ projectDir: dir, maxContinues: 3 }, NO_MANAGED);
    expect(json(policySnapshotPath()).sleep).toEqual({ since: expect.any(String), until: expect.any(String), projectDir: dir, maxContinues: 3, scope: "managers" });
    await applyPolicy(strict); // preset change keeps the sleep
    expect(json(policySnapshotPath()).sleep.projectDir).toBe(dir);
    await sleepOff(NO_MANAGED);
    expect(json(policySnapshotPath()).sleep).toBeUndefined();
  });

  test("sleepOff restores settings.json byte-identical (scope all); lastSleep how off; main group unchanged", async () => {
    const dir = repo();
    const before = await enforced();
    const mainBefore = json(settingsFile()).hooks.PreToolUse[0];
    const lockBefore = json(settingsFile()).hooks.PreToolUse[1];
    await sleepOn({ projectDir: dir, scope: "all" }, NO_MANAGED);
    expect(read(settingsFile())).not.toBe(before);
    const off = await sleepOff(NO_MANAGED);
    expect(read(settingsFile())).toBe(before);
    expect(json(settingsFile()).hooks.PreToolUse).toEqual([mainBefore, lockBefore]);
    expect(off.config.policy!.sleep).toBeUndefined();
    expect(off.config.policy!.lastSleep!.how).toBe("off");
    expect((await loadManifest()).policy!.extraHooks).toHaveLength(2); // the lock group and owner orders
  });

  test("a user's own denyInsteadOfPrompting and Stop hook survive on → off", async () => {
    const dir = repo();
    mkdirSync(ctx.claude, { recursive: true });
    const mine = { permissions: { denyInsteadOfPrompting: false }, hooks: { Stop: [{ hooks: [{ type: "command", command: "/usr/bin/true" }] }] } };
    writeFileSync(settingsFile(), JSON.stringify(mine, null, 2));
    const before = await enforced();
    await sleepOn({ projectDir: dir, scope: "all" }, NO_MANAGED);
    expect(json(settingsFile()).hooks.Stop).toHaveLength(5); // the user's, install's brain stop group, its sound group, its sync verify gate group, the sleep group
    await sleepOff(NO_MANAGED);
    expect(read(settingsFile())).toBe(before);
  });

  test("a hand-removed main group is re-added; the sleep PreToolUse group is never adopted in its place", async () => {
    const dir = repo();
    await enforced();
    await sleepOn({ projectDir: dir, scope: "all" }, NO_MANAGED);
    const full = json(settingsFile());
    const [main, , ask] = full.hooks.PreToolUse;
    writeFileSync(settingsFile(), JSON.stringify({ ...full, hooks: { ...full.hooks, PreToolUse: [ask] } }));
    await applyPolicy((c) => c);
    expect(json(settingsFile()).hooks.PreToolUse).toEqual([ask, main, messageLockHook().group]);
  });

  test("uninstall while asleep leaves settings.json byte-identical to before install", async () => {
    const dir = repo();
    mkdirSync(ctx.claude, { recursive: true });
    const original = '{\n  "theme": "dark",\n  "permissions": { "allow": ["Bash(ls)"] }\n}';
    writeFileSync(settingsFile(), original);
    await enforced();
    await sleepOn({ projectDir: dir, scope: "all" }, NO_MANAGED);
    await uninstall(resolveTarget("user"));
    expect(read(settingsFile())).toBe(original);
  });
});

describe("claudeVersionAtLeast", () => {
  const run = (out: string | null) => async () => out; // test-only: no real process
  test("compares x.y.z numerically; unknown version is ok: null", async () => {
    expect(await claudeVersionAtLeast("2.1.319", run("2.1.319 (Claude Code)\n"))).toEqual({ ok: true, version: "2.1.319" });
    expect(await claudeVersionAtLeast("2.1.319", run("2.1.40"))).toEqual({ ok: false, version: "2.1.40" });
    expect(await claudeVersionAtLeast("2.1.319", run("3.0.0"))).toEqual({ ok: true, version: "3.0.0" });
    expect(await claudeVersionAtLeast("2.1.319", run("1.9.999"))).toEqual({ ok: false, version: "1.9.999" });
    expect(await claudeVersionAtLeast("2.1.319", run(null))).toEqual({ ok: null, version: null });
    expect(await claudeVersionAtLeast("2.1.319", run("command not found"))).toEqual({ ok: null, version: null });
    await expect(claudeVersionAtLeast("two", run("2.1.319"))).rejects.toThrow('bad minimum version "two"');
  });
});

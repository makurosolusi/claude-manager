import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { sleepSpawnSettings, withSleepSettings } from "../src/host/host.sleep.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { childLaunch } from "../src/host/manager.spawn.ts";
import { PtyProcess } from "../src/host/pty.process.ts";
import { unwrapHook } from "../src/install/hook.command.form.ts";
import type { PolicySnapshot, SleepScope } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Sleep scope "managers": the host passes denyInsteadOfPrompting and the sleep hooks to each manager it spawns.

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const FAKE_TUI = join(import.meta.dir, "fixtures", "fake-tui.ts");
const HOUR = 3_600_000;
const EVENTS = ["PreToolUse", "Stop", "SessionStart", "UserPromptSubmit"];
const BIN = "/opt/cm/claude-manager"; // test-only: a compiled-binary path, so no dev opt-in is needed

const home = useTempHome();
const project = () => {
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
};
/** A snapshot asleep in `dir` for 2 h (or ended an hour ago). */
const asleepIn = (dir: string, scope: SleepScope = "managers", untilMs = 2 * HOUR): PolicySnapshot =>
  snapshotFor("balanced", {}, { sleep: { since: new Date().toISOString(), until: new Date(Date.now() + untilMs).toISOString(), projectDir: dir, maxContinues: 3, scope } });
const settingsOf = (cmd: string[]) => (cmd.includes("--settings") ? JSON.parse(cmd[cmd.indexOf("--settings") + 1]!) : null);

describe("sleepSpawnSettings", () => {
  test("managers scope in the sleep project: the deny key and one sleep group per event", () => {
    const s = sleepSpawnSettings(asleepIn(project()), project(), new Date(), () => {}, BIN)!;
    expect(s.permissions).toEqual({ denyInsteadOfPrompting: true });
    expect(Object.keys(s.hooks)).toEqual(EVENTS);
    expect(s.hooks.PreToolUse![0]!.matcher).toBe("^AskUserQuestion$");
    expect(unwrapHook(s.hooks.Stop![0]!.hooks[0]!)).toMatchObject({ command: expect.stringContaining("claude-manager"), args: ["hook", "sleep"] });
  });
  test("nothing when awake, for scope all (the user settings hold it), outside the project, or without a policy", () => {
    const dir = project();
    expect(sleepSpawnSettings(snapshotFor("balanced"), dir, new Date(), () => {}, BIN)).toBeNull();
    expect(sleepSpawnSettings(asleepIn(dir, "all"), dir, new Date(), () => {}, BIN)).toBeNull();
    expect(sleepSpawnSettings(asleepIn(dir, "managers", -HOUR), dir, new Date(), () => {}, BIN)).toBeNull();
    expect(sleepSpawnSettings(asleepIn("/elsewhere/repo"), dir, new Date(), () => {}, BIN)).toBeNull();
    expect(sleepSpawnSettings(null, dir, new Date(), () => {}, BIN)).toBeNull();
  });
  test("no hook command (a source-run host without the dev opt-in): the deny key still goes, the log says why", () => {
    delete process.env.CLAUDE_MANAGER_DEV_POLICY;
    const lines: string[] = [];
    const s = sleepSpawnSettings(asleepIn(project()), project(), new Date(), (l) => lines.push(l), "/usr/local/bin/bun")!;
    expect(s).toEqual({ permissions: { denyInsteadOfPrompting: true }, hooks: {} });
    expect(lines[0]).toContain("starting the manager without the sleep hooks");
  });
  test("withSleepSettings appends the groups after a terminal child's own and adds the key; null leaves it as is", () => {
    const base = { hooks: { Stop: [{ hooks: [{ type: "command" as const, command: "/x", args: ["hook", "term"] }] }] } };
    expect(withSleepSettings(base, null)).toBe(base);
    const merged = withSleepSettings(base, sleepSpawnSettings(asleepIn(project()), project(), new Date(), () => {}, BIN));
    expect(merged.hooks.Stop!.map((g) => unwrapHook(g.hooks[0]!).args.join(" "))).toEqual(["hook term", "hook sleep"]);
    expect((merged as { permissions?: unknown }).permissions).toEqual({ denyInsteadOfPrompting: true });
  });
  test("childLaunch passes --settings only when given", () => {
    const launch = (settingsJson?: string) =>
      childLaunch({ claudeBin: ["claude"], id: "11111111-2222-4333-8444-555555555555", agent: "manager", mode: "new", mcpConfig: "/m.json", env: {}, settingsJson }).cmd;
    expect(launch()).not.toContain("--settings");
    expect(settingsOf(launch('{"permissions":{"denyInsteadOfPrompting":true}}'))).toEqual({ permissions: { denyInsteadOfPrompting: true } });
  });
});

describe("the registry spawns managers with the night's settings", () => {
  const regs: ManagerRegistry[] = [];
  afterEach(async () => void (await Promise.all(regs.splice(0).map((r) => r.stopAll()))));

  function setup(mode: "chat" | "terminal", snap: () => PolicySnapshot | null) {
    const rec: ManagerRecord = {
      id: crypto.randomUUID(), cwd: project(), projectKey: "p", brainKey: "p", agent: "manager", mode, pinned: false, status: "suspended",
      transcriptPath: null, createdAt: new Date().toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [],
    };
    const cmds: string[][] = [];
    const reg = new ManagerRegistry({
      claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }),
      env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: "set-model-ok" }, onEvent: () => {}, settings: { ...MANAGERS_DEFAULTS },
      loadSnapshot: snap, save: () => {}, state: { version: 1, managers: [rec], pins: {} }, log: () => undefined, findTranscript: () => null,
      restore: async () => {}, spawn: (cmd, opts) => (cmds.push(cmd), ChatProcess.spawn(cmd, opts)),
      ptySpawn: (cmd, opts) => (cmds.push(cmd), PtyProcess.spawn(["bun", FAKE_TUI], opts)), // test-only: the fake TUI ignores claude's argv
    });
    regs.push(reg);
    return { reg, rec, cmds };
  }

  test.each(["chat", "terminal"] as const)("%s: asleep (managers) → denyInsteadOfPrompting and the sleep Stop hook; awake → neither", async (mode) => {
    const s = setup(mode, () => asleepIn(project()));
    await s.reg.resume(s.rec.id);
    const night = settingsOf(s.cmds[0]!);
    expect(night.permissions).toEqual({ denyInsteadOfPrompting: true });
    expect(JSON.stringify(night.hooks.Stop)).toContain('"hook","sleep"');
    const awake = setup(mode, () => null);
    await awake.reg.resume(awake.rec.id);
    const day = settingsOf(awake.cmds[0]!);
    expect(day?.permissions).toBeUndefined();
    expect(JSON.stringify(day ?? {})).not.toContain('"hook","sleep"');
  });
});

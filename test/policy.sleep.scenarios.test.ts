import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { installCommand } from "../src/commands/install.command.ts";
import { type Config, loadConfig } from "../src/config/config.store.ts";
import { type Approval, awayDecision } from "../src/host/approvals.ts";
import { sleepSpawnSettings } from "../src/host/host.sleep.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { writeModState } from "../src/mod/mod.state.ts";
import { applyPolicy, sleepOff, sleepOn } from "../src/policy/policy.apply.ts";
import { decide, nodePolicyFs, parseSnapshot } from "../src/policy/policy.eval.ts";
import { writeOrder } from "../src/policy/policy.orders.ts";
import { readOverlays, writeOverlays } from "../src/policy/policy.overlays.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { applyPreset, assertAwake, setCell, setDelegation } from "../src/policy/policy.service.ts";
import type { HookInput, PolicyResult, SleepScope } from "../src/policy/policy.types.ts";
import { useTempHome } from "./test.home.ts";

// Sleep end to end: a real install, policy apply and `sleepOn`, then `decide` on the compiled snapshot and the real
// `hook sleep` entry in a subprocess. The main session is a host manager (`claude --agent manager`, host env set).

const ctx = useTempHome();
const CLI = join(import.meta.dir, "../src/cli.ts");
const NO_MANAGED = { managed: [] as string[] }; // test-only: never read the machine's managed settings
const SID = "sess-night-1"; // test-only session id
const MIN = 60_000;
const settingsFile = () => join(ctx.claude, "settings.json");
const read = (p: string) => readFileSync(p, "utf8");
let repo = "";

/** Install, apply balanced with `tweak`, start sleep (`scope`, default managers) in a fresh git root. */
async function asleep(tweak: (c: Config) => Config = (c) => c, scope?: SleepScope): Promise<void> {
  repo = join(ctx.home, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  repo = realpathSync(repo);
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => tweak(applyPreset(c, "balanced", "user")));
  await sleepOn({ projectDir: repo, scope }, NO_MANAGED);
}

/** One PreToolUse call through `decide` on the compiled snapshot. `host: false` = the owner's own terminal session. */
function call(tool_name: string, tool_input: unknown, more: HookInput & { host?: boolean } = {}): PolicyResult {
  const { host = true, ...input } = more;
  const env = { CLAUDE_PROJECT_DIR: repo, HOME: ctx.home, ...(host ? { CLAUDE_MANAGER_HOST_SESSION: SID } : {}) };
  const snap = parseSnapshot(read(policySnapshotPath()));
  return decide({ tool_name, tool_input, cwd: repo, session_id: SID, agent_type: "manager", permission_mode: "default", ...input }, snap, nodePolicyFs, env);
}
const push = (more: HookInput & { host?: boolean } = {}) => call("Bash", { command: "git push origin main" }, more);

/** The real `hook sleep` entry for one Stop event of the host manager. */
async function stopHook(message: string) {
  const env = {
    PATH: process.env.PATH ?? "", HOME: ctx.home, CLAUDE_CONFIG_DIR: ctx.claude, CLAUDE_MANAGER_HOME: ctx.app, CLAUDE_PROJECT_DIR: repo,
    CLAUDE_MANAGER_HOST_SESSION: SID,
  };
  const stdin = JSON.stringify({ hook_event_name: "Stop", session_id: SID, cwd: repo, permission_mode: "default", last_assistant_message: message });
  const proc = Bun.spawn(["bun", CLI, "hook", "sleep"], { env, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const audit = read(join(ctx.app, "policy-audit.jsonl")).trim().split("\n").map((l) => JSON.parse(l) as { rule: string });
  return { stdout, stderr, rule: audit.at(-1)!.rule };
}

describe("sleep scenarios: the matrix still decides", () => {
  test("an owner Block cell stays blocked", async () => {
    await asleep((c) => setCell(c, "manager", "web", "deny"));
    expect(call("WebFetch", { url: "https://example.com" })).toMatchObject({ row: "manager", decision: "deny", rule: "role:manager.web" });
  });

  test("Push Ask is denied and queued for the owner's report", async () => {
    await asleep();
    const r = push();
    expect(r).toMatchObject({ row: "manager", cap: "push", decision: "deny", rule: "asleep:queued:role:manager.push" });
    expect(r.reason).toContain('under "Queued for the owner" in your sleep report');
  });

  test("Push Allow is allowed", async () => {
    await asleep((c) => setCell(c, "manager", "push", "allow"));
    expect(push()).toMatchObject({ decision: "allow", rule: "asleep:role:manager.push" });
  });

  test("an active owner order still lifts", async () => {
    await asleep();
    writeOrder(SID, ["push"], { source: "host" });
    expect(push()).toMatchObject({ decision: "allow", rule: "asleep:role:manager.push" });
    expect(push({ session_id: "other-session" }).decision).toBe("deny"); // the order is this session's only
  });

  test("a manager grant (overlay) within the delegation scope still works for its worker", async () => {
    await asleep((c) => setDelegation(c, { caps: ["web"] }));
    const until = new Date(Date.now() + 30 * MIN).toISOString();
    writeOverlays([...readOverlays(nodePolicyFs), { id: "g1", row: "coder", cap: "web", until, by: `manager:${SID}`, reason: "docs lookup" }], new Date());
    const worker = { agent_id: "w1", agent_type: "coder" };
    expect(call("WebFetch", { url: "https://example.com" }, worker)).toMatchObject({ row: "coder", decision: "allow", rule: "overlay:g1" });
    // Another session: no grant, so the worker's Ask goes to its manager, asleep or not.
    expect(call("WebFetch", { url: "https://example.com" }, { ...worker, session_id: "other-session" })).toMatchObject({ decision: "deny", rule: "to-manager:role:coder.web" });
  });

  test("bypassPermissions: no sleep denies", async () => {
    await asleep();
    expect(push({ permission_mode: "bypassPermissions" })).toMatchObject({ decision: "allow", rule: "asleep:role:manager.push" });
  });

  test("rm -r: the delete cell queues it for the owner, and the host denies any prompt", async () => {
    await asleep();
    const settings = JSON.parse(read(settingsFile())) as { permissions: { ask?: string[] } };
    expect(settings.permissions.ask).toBeUndefined();
    expect(call("Bash", { command: "rm -rf build" })).toMatchObject({ decision: "deny", cap: "delete", rule: "asleep:queued:role:manager.delete" });
    const snap = parseSnapshot(read(policySnapshotPath()));
    // The prompt Claude Code raises for the ask rule: a new manager denies it itself, a running one through the host.
    expect(sleepSpawnSettings(snap, repo, new Date(), () => {})?.permissions).toEqual({ denyInsteadOfPrompting: true });
    const approval = { tool: "Bash", input: { command: "rm -rf build" } } as unknown as Approval; // test-only: awayDecision ignores it
    expect(awayDecision(approval, snap, repo, new Date())).toMatchObject({ decision: "deny", by: "away" });
  });
});

describe("sleep scenarios: unattended-unsafe commands", () => {
  test("update is refused while asleep (assertAwake)", async () => {
    await asleep();
    let err: unknown;
    try {
      assertAwake(await loadConfig());
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).message).toContain('run "claude-manager sleep off" first');
  });

  test("install is refused while asleep; --dry-run still works", async () => {
    await asleep();
    const before = read(settingsFile());
    await expect(installCommand.run(["--scope", "user"])).rejects.toThrow("sleep mode is on until");
    const log = console.log;
    console.log = () => {}; // test-only: the dry run prints its plan
    try {
      expect(await installCommand.run(["--scope", "user", "--dry-run"])).toBe(0);
    } finally {
      console.log = log;
    }
    expect(read(settingsFile())).toBe(before);
  });
});

describe("sleep scenarios: scope and wake", () => {
  test("managers only: the user settings stay byte-identical, and the owner's own session gets no sleep denies", async () => {
    repo = join(ctx.home, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    repo = realpathSync(repo);
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy((c) => applyPreset(c, "balanced", "user"));
    const before = read(settingsFile());
    await sleepOn({ projectDir: repo }, NO_MANAGED);
    expect(read(settingsFile())).toBe(before);
    expect(push({ host: false })).toMatchObject({ decision: "ask", rule: "role:manager.push" }); // the owner's terminal: asks as usual
    expect(push().decision).toBe("deny"); // the host manager: queued
  });

  test.each(["managers", "all"] as const)("wake (%s) removes the night overlays and restores the settings byte-identical", async (scope) => {
    repo = join(ctx.home, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    repo = realpathSync(repo);
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy((c) => applyPreset(c, "balanced", "user"));
    const before = read(settingsFile());
    await sleepOn({ projectDir: repo, scope }, NO_MANAGED);
    expect(readOverlays(nodePolicyFs).filter((o) => o.by === "sleep").length).toBeGreaterThan(0);
    await sleepOff(NO_MANAGED);
    expect(readOverlays(nodePolicyFs).filter((o) => o.by === "sleep")).toEqual([]);
    expect(read(settingsFile())).toBe(before);
  });

  test("all: the owner's own session is covered too", async () => {
    await asleep((c) => c, "all");
    expect(push({ host: false }).rule).toBe("asleep:queued:role:manager.push");
  });
});

describe("sleep scenarios: budget", () => {
  const base = { version: 1 as const, routing: "smart" as const, planGuard: false, tiers: { basic: "b", work: "w", think: "t" } }; // test-only

  test("a budget pause stops continuations; without it the manager is sent back to work", async () => {
    await asleep();
    writeModState({ ...base, perManager: { [SID]: { dropPrompts: false } } } as never);
    const go = await stopHook("half done");
    expect([JSON.parse(go.stdout).decision, go.rule]).toEqual(["block", "sleep:continue"]);
    writeModState({ ...base, perManager: { [SID]: { dropPrompts: true } } } as never);
    const paused = await stopHook("still half done");
    expect(paused).toMatchObject({ stdout: "", rule: "sleep:budget" });
    expect(paused.stderr).toContain("budget paused, not continuing");
  });
});

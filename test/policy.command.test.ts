import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { policyCommand } from "../src/commands/policy.command.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { policyAuditFilePath, policySnapshotPath } from "../src/policy/policy.paths.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const settings = () => join(ctx.claude, "settings.json");
const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : undefined);
const installUser = async () => void (await install(resolveTarget("user"), await loadConfig()));

async function run(...args: string[]): Promise<{ out: string; code: number }> {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const code = await policyCommand.run(args);
    return { out: log.mock.calls.map((c) => String(c[0])).join("\n"), code };
  } finally {
    log.mockRestore();
  }
}
const fail = async (...args: string[]) => {
  try {
    await run(...args);
  } catch (err) {
    expect(err).toBeInstanceOf(CliError);
    return (err as CliError).message;
  }
  throw new Error("expected a CliError");
};
const snapshot = () => JSON.parse(read(policySnapshotPath())!);

describe("policy command", () => {
  test("is registered", () => {
    expect(commands.map((c) => c.name)).toContain("policy");
  });

  test("apply balanced writes settings and snapshot", async () => {
    await installUser();
    const { out, code } = await run("apply", "balanced", "--yes");
    expect(code).toBe(0);
    expect(out).toContain("+ permissions.deny");
    expect(out).not.toContain("permissions.ask");
    expect(out).toContain(`snapshot: ${policySnapshotPath()}`);
    expect(read(settings())).toContain("hook");
    expect(snapshot().matrix.coder.edit).toBeDefined();
  });

  test("apply without --yes on a non-TTY asks for --yes and writes nothing", async () => {
    await installUser();
    const before = read(settings());
    expect(await fail("apply", "balanced")).toContain("--yes");
    expect(read(settings())).toBe(before);
  });

  test("--dry-run prints the preview and writes nothing", async () => {
    await installUser();
    const before = read(settings());
    const { out } = await run("apply", "strict", "--dry-run");
    expect(out).toContain("Dry run, nothing written.");
    expect(out).toContain("+ permissions.deny");
    expect(read(settings())).toBe(before);
    expect(existsSync(policySnapshotPath())).toBe(false);
    expect((await loadConfig()).policy).toBeUndefined();
  });

  test("set coder edit deny changes the snapshot; the owner may set push allow", async () => {
    await installUser();
    await run("apply", "balanced", "--yes");
    await run("set", "coder", "edit", "deny");
    expect(snapshot().matrix.coder.edit).toBe("deny");
    expect((await loadConfig()).policy!.overrides).toEqual({ coder: { edit: "deny" } });
    const { code } = await run("set", "coder", "push", "allow");
    expect(code).toBe(0);
    expect(snapshot().matrix.coder.push).toBe("allow");
    expect((await loadConfig()).policy!.overrides).toEqual({ coder: { edit: "deny", push: "allow" } });
    expect(await fail("set", "coder", "push", "sometimes")).toContain("bad decision");
  });

  test("set-flag workers-ask-manager off/on lands in the snapshot; no rm -r settings rule is ever written", async () => {
    await installUser();
    await run("apply", "balanced", "--yes");
    expect(read(settings())).not.toContain("Bash(rm -r");
    expect(snapshot().workersAskManager).toBe(true);
    expect((await run("set-flag", "workers-ask-manager", "off")).code).toBe(0);
    expect((await loadConfig()).policy!.workersAskManager).toBe(false);
    expect(snapshot().workersAskManager).toBe(false);
    await run("set-flag", "workers-ask-manager", "on");
    expect(snapshot().workersAskManager).toBe(true);
    expect(await fail("set-flag", "workers-ask-manager", "maybe")).toContain("policy set-flag: expected workers-ask-manager <on|off>");
    expect(await fail("set-flag", "protect-recursive-delete", "on")).toContain("policy set-flag");
  });

  test("set-flag handback-guard: on by default, off lands in config and snapshot and survives a preset change", async () => {
    await installUser();
    await run("apply", "balanced", "--yes");
    expect(snapshot().handbackGuard).toBe(true);
    expect((await run("set-flag", "handback-guard", "off")).code).toBe(0);
    expect((await loadConfig()).policy!.handbackGuard).toBe(false);
    expect(snapshot().handbackGuard).toBe(false);
    await run("apply", "strict", "--yes");
    expect(snapshot().handbackGuard).toBe(false);
    await run("set-flag", "handback-guard", "on");
    expect(snapshot().handbackGuard).toBe(true);
  });

  test("set-flag main-uses-agent-row off makes a --agent manager session read the main row; on brings it back", async () => {
    await installUser();
    await run("apply", "balanced", "--yes");
    expect(snapshot().mainUsesAgentRow).toBe(true);
    expect((await run("set-flag", "main-uses-agent-row", "off")).code).toBe(0);
    expect([(await loadConfig()).policy!.mainUsesAgentRow, snapshot().mainUsesAgentRow]).toEqual([false, false]);
    await run("set-flag", "main-uses-agent-row", "on");
    expect(snapshot().mainUsesAgentRow).toBe(true);
    expect(await fail("set-flag", "main-uses-agent-row", "maybe")).toContain("main-uses-agent-row <on|off>");
  });

  test("disable reverts the settings bytes, enable restores the policy", async () => {
    await installUser();
    const before = read(settings());
    await run("apply", "balanced", "--yes");
    expect(read(settings())).not.toBe(before);
    await run("disable");
    expect(read(settings())).toBe(before);
    expect(existsSync(policySnapshotPath())).toBe(false);
    await run("enable");
    expect(read(settings())).toContain("hook");
  });

  test("show prints each row, preset and override markers", async () => {
    await installUser();
    await run("apply", "balanced", "--yes");
    await run("set", "coder", "edit", "deny");
    const { out } = await run("show");
    expect(out).toContain("policy: enabled  preset: balanced  scope: user");
    expect(out).toContain(`settings: ${settings()}  hook: ok`);
    for (const row of ["main", "coder", "unknown"]) expect(out).toMatch(new RegExp(`^${row}\\s`, "m"));
    expect(out).toMatch(/^coder\s.*deny\*/m);
    const json = JSON.parse((await run("show", "--json")).out);
    expect(json.rows.find((r: { row: string }) => r.row === "coder").cells.edit).toEqual({ decision: "deny", source: "override" });
  });

  test("escalation is gone: no policy escalate subcommand, no --no-escalate flag, no escalate line in show or apply", async () => {
    await installUser();
    const applied = (await run("apply", "balanced", "--yes")).out;
    expect(applied).not.toMatch(/escalat/i);
    expect((await run("show")).out).not.toMatch(/escalat/i);
    expect(await fail("escalate", "off")).toContain('policy: unknown subcommand "escalate"');
    await expect(run("apply", "balanced", "--yes", "--no-escalate")).rejects.toThrow("no-escalate");
    expect(policyCommand.usage).not.toMatch(/escalat/i);
  });

  test("show before any apply says so", async () => {
    const { out } = await run("show");
    expect(out).toContain("not set up");
  });

  test("bad subcommand and bad arguments are usage errors", async () => {
    expect(await fail("frobnicate")).toContain('policy: unknown subcommand "frobnicate".\n\nUsage: claude-manager policy');
    expect(await fail()).toContain("policy: missing subcommand.\n\nUsage: claude-manager policy");
    // Push Allow never covers rm -r, so the usage text must not promise it (minor 4).
    expect(policyCommand.usage).toContain("rm -r is the delete cell");
    expect(policyCommand.usage).not.toMatch(/runs rm/);
    expect(await fail("apply", "loud", "--yes")).toContain('policy apply: unknown preset "loud": use ');
    expect(await fail("apply", "--yes")).toContain("policy apply: missing preset");
    expect(await fail("set", "coder")).toContain("policy set: expected <row> <capability> <allow|ask|deny|default>.\n\nUsage: claude-manager policy");
  });

  test("without an install, apply tells the user to install", async () => {
    expect(await fail("apply", "balanced", "--yes")).toContain('Run "claude-manager install --scope user"');
    expect(await fail("set", "coder", "edit", "deny")).toContain("policy apply balanced");
  });

  test("audit with no decisions prints an empty message", async () => {
    expect((await run("audit")).out).toContain("no policy decisions since");
  });

  test("audit lists the recorded decisions, with no escalation note", async () => {
    // test-only fixture event
    const event = { ts: new Date().toISOString(), session_id: "s1", agent_id: "a1", role: "coder", tool: "Edit", cap: "edit", decision: "deny", rule: "escalated:edit", mode: "default" };
    mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
    writeFileSync(policyAuditFilePath(), JSON.stringify(event) + "\n");
    const { out } = await run("audit");
    expect(out).not.toContain("note:");
    expect(out).toContain("escalated:edit"); // an old line keeps its recorded rule
    expect((await run("audit", "--since", "1h", "--role", "nobody")).out).toContain("no policy decisions");
  });

  test("set-paths stores a row's extraPaths and compiles them; default drops the override; bad globs are refused", async () => {
    await installUser();
    await run("apply", "balanced", "--yes");
    expect(snapshot().extraPaths).toBeUndefined(); // no row has any by default
    const documented = "~/.claude/CLAUDE.md,**/CLAUDE.md,**/CLAUDE.local.md,~/.claude/projects/*/memory/**"; // docs/policy.md
    await run("set-paths", "steward", documented);
    await run("set", "coder", "web", "deny"); // another write runs the migration
    expect(snapshot().extraPaths.steward.map((e: { glob: string }) => e.glob).sort()).toEqual(documented.split(",").sort());
    expect((await run("set-paths", "steward", "~/.claude/CLAUDE.md,~/.claude/agents/**")).code).toBe(0);
    expect((await loadConfig()).policy!.extraPaths).toEqual({ steward: ["~/.claude/CLAUDE.md", "~/.claude/agents/**"] });
    expect(snapshot().extraPaths.steward).toEqual([
      { glob: "~/.claude/CLAUDE.md", re: "^~/\\.claude/CLAUDE\\.md$" }, { glob: "~/.claude/agents/**", re: "^~/\\.claude/agents(?:/.*)?$" },
    ]);
    await run("set-paths", "coder", "none");
    await run("set-paths", "steward", "default");
    expect((await loadConfig()).policy!.extraPaths).toEqual({ coder: [] });
    expect(snapshot().extraPaths).toBeUndefined();
    expect(await fail("set-paths", "steward", "relative/x")).toContain("must start with");
    expect(await fail("set-paths", "steward", "~/**")).toContain("reaches everything");
    expect(await fail("set-paths", "ghost", "~/x")).toContain('unknown policy row "ghost"');
  });

  test("apply from a source run needs --dev-hook or the env opt-in", async () => {
    delete process.env.CLAUDE_MANAGER_DEV_POLICY; // useTempHome restores it after the test
    await installUser();
    expect(await fail("apply", "balanced", "--yes")).toContain("must run from the installed binary");
    expect(read(settings())).not.toContain("pre-tool-use");
    expect((await run("apply", "balanced", "--yes", "--dev-hook")).code).toBe(0);
    expect(read(settings())).toContain("pre-tool-use");
  });
});

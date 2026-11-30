import { afterEach, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_TIER_MODELS, type Config } from "../src/config/config.store.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { effectivePolicy, matrixOf } from "../src/policy/policy.effective.ts";
import { DEFAULT_TEST_COMMANDS } from "../src/policy/policy.presets.ts";
import { clearSleep, requirePolicy } from "../src/policy/policy.service.ts";
import type { HookInput, PolicyConfig, PolicySnapshot, Protect } from "../src/policy/policy.types.ts";

// test-only: a config with no customisations, as withDefaults({}) would build it.
export const baseConfig = (extra: Partial<Config> = {}): Config => ({
  tiers: { ...DEFAULT_TIER_MODELS }, roleModels: {}, customRoles: {}, disabledRoles: [], storePromptText: true, ...extra,
});

export const policyConfig = (protect: Protect, overrides: PolicyConfig["overrides"] = {}): PolicyConfig =>
  ({ enabled: true, protect, scope: "user", overrides });

/** A policy stored but turned off, as a 2.x `policy disable` left it. */
export const disablePolicy = (config: Config): Config =>
  ({ ...structuredClone(config), policy: { ...requirePolicy(clearSleep(config, "off", new Date())), enabled: false } });

/** Protection `ask` with owner cells to request changes on: coder.shell ask, coder.read and coder.edit allow. */
export const withCells = (c: Config): Config => ({ ...c, policy: policyConfig("ask", { coder: { shell: "ask", read: "allow", edit: "allow" } }) });

export function snapshotFor(protect: Protect, overrides: PolicyConfig["overrides"] = {}, extra: Partial<PolicySnapshot> = {}): PolicySnapshot {
  const matrix = matrixOf(effectivePolicy({ ...baseConfig(), policy: policyConfig(protect, overrides) }));
  return {
    version: 3, compiledBy: "test", configSha: "test", protect, matrix, testCommands: [...DEFAULT_TEST_COMMANDS],
    delegate: { caps: [], maxTtlMin: 120 }, ...extra,
  };
}

/** Temp project + HOME per test under `base`, realpath'd (macOS /var → /private/var). */
export function useProject(base = tmpdir()) {
  const ctx = { root: "", project: "", home: "", outside: "" };
  beforeEach(() => {
    ctx.root = realpathSync(mkdtempSync(join(base, "cm-policy-")));
    ctx.project = join(ctx.root, "project");
    ctx.home = join(ctx.root, "home");
    ctx.outside = join(ctx.root, "outside");
    for (const d of [ctx.project, ctx.home, ctx.outside]) mkdirSync(d, { recursive: true });
  });
  afterEach(() => rmSync(ctx.root, { recursive: true, force: true }));
  const write = (path: string, text = "x") => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  /** Worker call: agent_id set, cwd = project. */
  const call = (snap: PolicySnapshot, agent_type: unknown, tool_name: string, tool_input: unknown, more: HookInput = {}) =>
    decide({ agent_id: "a1", agent_type, tool_name, tool_input, cwd: ctx.project, ...more }, snap, nodePolicyFs, { HOME: ctx.home, CLAUDE_PROJECT_DIR: ctx.project });
  const bash = (snap: PolicySnapshot, role: string, command: string) => call(snap, role, "Bash", { command });
  return { ctx, write, call, bash };
}

import { isAbsolute } from "node:path";
import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { effectivePolicy } from "./policy.effective.ts";
import {
  assertCells, assertOverrides, assertTestCommands, CAPABILITIES, DECISIONS, isCapability, isDecision,
  isPresetName, PRESET_NAMES,
} from "./policy.presets.ts";
import type { Capability, Decision, PolicyConfig, PresetName } from "./policy.types.ts";

const POLICY_KEYS = new Set(["enabled", "preset", "scope", "projectDir", "overrides", "defaultMode", "testCommands", "escalate"]);

/** Throws the 409 CliError used for state conflicts (no policy yet, source-run hook). */
export const conflict = (msg: string): never => {
  throw new CliError(msg, 1, "conflict");
};

/** The stored policy; 409 when it was never set up. */
export function requirePolicy(config: Config): PolicyConfig {
  if (!config.policy) conflict('no permission policy yet. Run "claude-manager policy apply balanced" first');
  return config.policy!;
}

/** Throws a 400 CliError unless `policy` is a complete, valid PolicyConfig (used on every write, whoever built it). */
export function assertPolicy(policy: unknown): asserts policy is PolicyConfig {
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) throw new CliError("policy: expected an object");
  const p = policy as Record<string, unknown>;
  const unknown = Object.keys(p).filter((k) => !POLICY_KEYS.has(k));
  if (unknown.length) throw new CliError(`policy: unknown field "${unknown[0]}"`);
  if (typeof p.enabled !== "boolean") throw new CliError("policy.enabled: expected true or false");
  if (!isPresetName(p.preset)) throw new CliError(`unknown preset "${String(p.preset)}". Use ${PRESET_NAMES.join(", ")}`);
  if (p.scope !== "user" && p.scope !== "project") throw new CliError(`invalid scope "${String(p.scope)}": use "user" or "project"`);
  if (p.scope === "project" && (typeof p.projectDir !== "string" || !isAbsolute(p.projectDir))) {
    throw new CliError("project scope policy needs an absolute project directory (the git root)");
  }
  if (p.scope === "user" && p.projectDir !== undefined) throw new CliError("projectDir is only valid with project scope");
  assertOverrides(p.overrides);
  if (p.defaultMode !== undefined && p.defaultMode !== null && p.defaultMode !== "acceptEdits") {
    throw new CliError('defaultMode: only "acceptEdits" (or null) can be written');
  }
  if (p.testCommands !== undefined) assertTestCommands(p.testCommands);
  if (p.escalate !== undefined && typeof p.escalate !== "boolean") throw new CliError("policy.escalate: expected true or false");
}

const withPolicy = (config: Config, policy: PolicyConfig): Config => {
  assertPolicy(policy);
  return { ...structuredClone(config), policy };
};

/**
 * Sets the preset and scope and turns the policy on. Resets overrides (§7). `defaultMode`/`testCommands` left out keep
 * their stored value; `projectDir` is required for project scope. `escalate` keeps the caller's value, else the stored one, else on (first setup, or a v0.4.0 policy without the field).
 */
export function applyPreset(
  config: Config, preset: PresetName, scope: "user" | "project",
  extra: { projectDir?: string; defaultMode?: "acceptEdits" | null; testCommands?: string[]; escalate?: boolean } = {},
): Config {
  const prev = config.policy;
  const policy: PolicyConfig = { enabled: true, preset, scope, overrides: {}, escalate: extra.escalate ?? prev?.escalate ?? true };
  if (scope === "project") policy.projectDir = extra.projectDir;
  const defaultMode = extra.defaultMode !== undefined ? extra.defaultMode : prev?.defaultMode;
  if (defaultMode !== undefined) policy.defaultMode = defaultMode;
  const testCommands = extra.testCommands ?? prev?.testCommands;
  if (testCommands !== undefined) policy.testCommands = [...testCommands];
  return withPolicy(config, policy);
}

/** 404 unless `row` is main, an enabled role or unknown. */
function assertRow(config: Config, row: string): void {
  if (!effectivePolicy(config).some((r) => r.row === row)) throw new CliError(`unknown policy row "${row}". Rows: main, your enabled roles, unknown`, 1, "not_found");
}

/**
 * Sets one cell. A value equal to the preset drops the override, so the cell reads `source: "preset"` again;
 * `default` is a real value ("no hook decision"), not "back to preset".
 */
export function setCell(config: Config, row: string, cap: string, decision: string): Config {
  const policy = requirePolicy(config);
  assertRow(config, row);
  if (!isCapability(cap)) throw new CliError(`unknown capability "${cap}". Known: ${CAPABILITIES.join(", ")}`);
  if (!isDecision(decision)) throw new CliError(`bad decision "${decision}". Use ${DECISIONS.join(", ")}`);
  assertCells({ [cap]: decision }, row);
  const base = effectivePolicy({ ...config, policy: { ...policy, overrides: {} } }).find((r) => r.row === row)!.cells;
  const overrides = structuredClone(policy.overrides);
  const cells: Partial<Record<Capability, Decision>> = Object.hasOwn(overrides, row) ? overrides[row]! : {};
  if (base[cap].decision === decision) delete cells[cap];
  else cells[cap] = decision;
  if (Object.keys(cells).length) overrides[row] = cells;
  else delete overrides[row];
  return withPolicy(config, { ...policy, overrides });
}

/** Replaces all overrides; every row must exist. */
export function setOverrides(config: Config, overrides: unknown): Config {
  const policy = requirePolicy(config);
  assertOverrides(overrides);
  for (const row of Object.keys(overrides)) assertRow(config, row);
  return withPolicy(config, { ...policy, overrides: structuredClone(overrides) });
}

/** Replaces the test command list (null = back to the defaults). */
export function setTestCommands(config: Config, testCommands: unknown): Config {
  const { testCommands: _old, ...policy } = requirePolicy(config);
  if (testCommands === null) return withPolicy(config, policy);
  assertTestCommands(testCommands);
  return withPolicy(config, { ...policy, testCommands: [...testCommands] });
}

/** Turns worker escalation on or off (worker `ask` → deny + "report to the manager"). */
export const setEscalate = (config: Config, on: boolean): Config => withPolicy(config, { ...requirePolicy(config), escalate: on });

/** Turns the stored policy back on (writes settings + snapshot again on apply). */
export const enablePolicy = (config: Config): Config => withPolicy(config, { ...requirePolicy(config), enabled: true });

/** Turns the policy off; the matrix stays in config.json so enable restores it (§5 DELETE). */
export const disablePolicy = (config: Config): Config => withPolicy(config, { ...requirePolicy(config), enabled: false });

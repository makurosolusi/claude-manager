import { isAbsolute } from "node:path";
import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { effectivePolicy } from "./policy.effective.ts";
import {
  assertCells, assertOverrides, assertTestCommands, CAPABILITIES, DECISIONS, isCapability, isDecision,
  isPresetName, PRESET_NAMES,
} from "./policy.presets.ts";
import { assertSleep, clockOf, parseUntil, SLEEP_DEFAULT_CONTINUES } from "./policy.sleep.ts";
import type { Capability, Decision, PolicyConfig, PresetName } from "./policy.types.ts";

const POLICY_KEYS = new Set(["enabled", "preset", "scope", "projectDir", "overrides", "defaultMode", "testCommands", "escalate", "sleep", "lastSleep"]);
const SLEEP_ENDS = new Set(["off", "auto"]);
const SLEEP_NEEDS_POLICY = 'sleep mode needs the permission policy on. Run "claude-manager policy apply balanced"';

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
  if (p.sleep !== undefined) assertStoredSleep(p.sleep);
  if (p.lastSleep !== undefined) {
    assertStoredSleep(p.lastSleep);
    const last = p.lastSleep as Record<string, unknown>;
    if (typeof last.endedAt !== "string" || Number.isNaN(Date.parse(last.endedAt))) throw new CliError("policy.lastSleep.endedAt: expected an ISO time");
    if (!SLEEP_ENDS.has(last.how as string)) throw new CliError('policy.lastSleep.how: expected "off" or "auto"');
  }
}

/** A stored window is checked against its own start, so it stays valid after `since` (assertSleep's range rule). */
const assertStoredSleep = (v: unknown) => assertSleep(v, new Date(Date.parse((v as { since?: string })?.since ?? "")));

/** Why this policy can't hold a sleep (spec PLAN/09 §2.3), or null. */
function sleepConflict(p: PolicyConfig): string | null {
  if (!p.enabled) return SLEEP_NEEDS_POLICY;
  if (p.escalate !== true) return 'sleep mode needs worker escalation. Run "claude-manager policy escalate on"';
  if (p.scope !== "user") {
    return 'sleep mode needs a user-scope policy (denyInsteadOfPrompting is read from ~/.claude/settings.json). Run "claude-manager policy apply balanced --scope user"';
  }
  if (p.preset !== "strict" && p.preset !== "balanced") return 'sleep mode needs the Strict or Balanced preset. Run "claude-manager policy apply balanced"';
  return null;
}

/** Every write: a policy that holds a sleep must still meet the sleep preconditions, else 409 (§2.2 rule 4). */
const withPolicy = (config: Config, policy: PolicyConfig): Config => {
  assertPolicy(policy);
  if (policy.sleep && sleepConflict(policy)) conflict(`sleep mode is on until ${clockOf(policy.sleep.until)}; run "claude-manager sleep off" first`);
  return { ...structuredClone(config), policy };
};

/**
 * Starts a sleep window for `projectDir` (absolute; the git-root check is the apply layer's). `until` is HH:MM, ISO or
 * empty (default hours); `maxContinues` defaults to SLEEP_DEFAULT_CONTINUES. 409 on a failed precondition, 400 on bad input.
 */
export function setSleep(config: Config, input: { until?: string; maxContinues?: number; projectDir: string }, now: Date): Config {
  const policy = config.policy;
  if (!policy?.enabled) return conflict(SLEEP_NEEDS_POLICY);
  if (policy.sleep) conflict(`sleep mode is already on until ${clockOf(policy.sleep.until)}. Run "claude-manager sleep off" first`);
  const why = sleepConflict(policy);
  if (why) conflict(why);
  const sleep = {
    since: now.toISOString(), until: parseUntil(input.until, now), projectDir: input.projectDir,
    maxContinues: input.maxContinues ?? SLEEP_DEFAULT_CONTINUES,
  };
  assertSleep(sleep, now);
  return withPolicy(config, { ...policy, sleep });
}

/** Ends the sleep: `sleep` → `lastSleep` with `endedAt` and `how`. No sleep set → `config` unchanged. */
export function clearSleep(config: Config, how: "off" | "auto", now: Date): Config {
  if (!config.policy?.sleep) return config;
  const { sleep, ...policy } = config.policy;
  return withPolicy(config, { ...policy, lastSleep: { ...sleep, endedAt: now.toISOString(), how } });
}

/** `clearSleep(…, "auto")` once `until` has passed; otherwise `config` unchanged. */
export const finalizeExpiredSleep = (config: Config, now: Date): Config =>
  config.policy?.sleep && Date.parse(config.policy.sleep.until) <= now.getTime() ? clearSleep(config, "auto", now) : config;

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
  // Sleep state survives a preset change; withPolicy refuses a change that breaks an active sleep.
  if (prev?.sleep) policy.sleep = structuredClone(prev.sleep);
  if (prev?.lastSleep) policy.lastSleep = structuredClone(prev.lastSleep);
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

/** Turns the policy off (ending any sleep first, `how: "off"`); the matrix stays in config.json so enable restores it (§5 DELETE). */
export const disablePolicy = (config: Config): Config => {
  const policy = requirePolicy(clearSleep(config, "off", new Date()));
  return withPolicy(config, { ...policy, enabled: false });
};

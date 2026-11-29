import { isAbsolute } from "node:path";
import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { assertDelegation, delegationOf } from "./policy.delegation.ts";
import { effectivePolicy } from "./policy.effective.ts";
import {
  assertCells, assertOverrides, assertTestCommands, CAPABILITIES, DECISIONS, isCapability, isDecision,
  isPresetName, OWNER_ONLY_CAPS, PRESET_NAMES,
} from "./policy.presets.ts";
import { assertSleep, clockOf, parseUntil, SLEEP_DEFAULT_CONTINUES } from "./policy.sleep.ts";
import { applySleepFixes, assertSleepRestore, undoSleepFixes } from "./policy.sleep.fix.ts";
import type { Capability, Decision, PolicyConfig, PresetName, TemporaryCell } from "./policy.types.ts";

const POLICY_KEYS = new Set([
  "enabled", "preset", "scope", "projectDir", "overrides", "defaultMode", "testCommands", "escalate", "sleep", "lastSleep", "temporary",
  "delegation",
]);
const SLEEP_ENDS = new Set(["off", "auto"]);
export const TEMPORARY_PUSH_ALLOW_ERROR = "push is owner-only; push allow can't be temporary. The owner sets it on the Policy page";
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
  if (p.temporary !== undefined) assertTemporary(p.temporary);
  if (p.delegation !== undefined) assertDelegation(p.delegation);
}

/** Throws a 400 CliError unless `v` is a list of valid temporary cells, at most one per row and capability. */
function assertTemporary(v: unknown): asserts v is TemporaryCell[] {
  if (!Array.isArray(v)) throw new CliError("policy.temporary: expected a list");
  const seen = new Set<string>();
  for (const t of v) {
    if (!t || typeof t !== "object" || typeof t.row !== "string" || !t.row) throw new CliError("policy.temporary: each entry needs a row");
    assertCells({ [String(t.cap)]: t.decision }, `policy.temporary ${t.row}`);
    // Temporary cells come from approved agent requests, which never carry push allow; `from` may (the owner's own value).
    if (t.decision === "allow" && OWNER_ONLY_CAPS.includes(t.cap)) throw new CliError(TEMPORARY_PUSH_ALLOW_ERROR);
    assertCells({ [String(t.cap)]: t.from }, `policy.temporary ${t.row} (from)`);
    if (typeof t.until !== "string" || Number.isNaN(Date.parse(t.until))) throw new CliError("policy.temporary.until: expected an ISO time");
    const key = `${t.row}.${t.cap}`;
    if (seen.has(key)) throw new CliError(`policy.temporary: ${key} is listed twice`);
    seen.add(key);
  }
}

/** `policy` with `temporary` set to `list`, or the key removed when the list is empty. */
const withTemporary = (policy: PolicyConfig, list: TemporaryCell[]): PolicyConfig => {
  const { temporary: _old, ...rest } = policy;
  return list.length ? { ...rest, temporary: list } : rest;
};

/** The effective decision of one cell; undefined when the row doesn't exist. */
export const cellValue = (config: Config, row: string, cap: Capability): Decision | undefined =>
  effectivePolicy(config).find((r) => r.row === row)?.cells[cap].decision;

/** A stored window is checked against its own start, so it stays valid after `since` (assertSleep's range rule). */
const assertStoredSleep = (v: unknown) => {
  assertSleep(v, new Date(Date.parse((v as { since?: string })?.since ?? "")));
  if (v.restore !== undefined) assertSleepRestore(v.restore);
};

/**
 * Why this policy can't hold a sleep (spec PLAN/09 §2.3), or null. Every preset qualifies (v1.0.0): the spec's
 * Strict/Balanced-only rule had no safety reason, see SLEEP_MAIN_ROW. Each remaining check is what `--fix` changes.
 */
function sleepConflict(p: PolicyConfig): string | null {
  if (!p.enabled) return SLEEP_NEEDS_POLICY;
  if (p.escalate !== true) return 'sleep mode needs worker escalation. Run "claude-manager policy escalate on"';
  if (p.scope !== "user") {
    return 'sleep mode needs a user-scope policy (denyInsteadOfPrompting is read from ~/.claude/settings.json). Run "claude-manager policy apply balanced --scope user"';
  }
  return null;
}
const FIX_HINT = ', or "claude-manager sleep on --fix" to change it for the night (undone on wake) and start';

/** Every write: a policy that holds a sleep must still meet the sleep preconditions, else 409 (§2.2 rule 4). */
const withPolicy = (config: Config, policy: PolicyConfig): Config => {
  assertPolicy(policy);
  if (policy.sleep && sleepConflict(policy)) conflict(`sleep mode is on until ${clockOf(policy.sleep.until)}; run "claude-manager sleep off" first`);
  return { ...structuredClone(config), policy };
};

/**
 * Starts a sleep window for `projectDir` (absolute; the git-root check is the apply layer's). `until` is HH:MM, ISO or
 * empty (default hours); `maxContinues` defaults to SLEEP_DEFAULT_CONTINUES. 409 on a failed precondition, 400 on bad input.
 * `fix` first applies `sleepFixes` (policy on, escalation on, user scope) and records them in `sleep.restore` for wake.
 */
export function setSleep(
  config: Config, input: { until?: string; maxContinues?: number; projectDir: string; fix?: boolean }, now: Date,
): Config {
  const stored = config.policy;
  if (!stored) return conflict(SLEEP_NEEDS_POLICY);
  if (stored.sleep) conflict(`sleep mode is already on until ${clockOf(stored.sleep.until)}. Run "claude-manager sleep off" first`);
  const { policy, restore } = input.fix ? applySleepFixes(stored) : { policy: stored, restore: undefined };
  const why = sleepConflict(policy);
  if (why) conflict(why + FIX_HINT);
  const sleep = {
    since: now.toISOString(), until: parseUntil(input.until, now), projectDir: input.projectDir,
    maxContinues: input.maxContinues ?? SLEEP_DEFAULT_CONTINUES, ...(restore ? { restore } : {}),
  };
  assertSleep(sleep, now);
  return withPolicy(config, { ...policy, sleep });
}

/** Ends the sleep: `sleep` → `lastSleep` with `endedAt` and `how`, undoing `sleep.restore`. No sleep → `config` unchanged. */
export function clearSleep(config: Config, how: "off" | "auto", now: Date): Config {
  if (!config.policy?.sleep) return config;
  const { sleep: { restore, ...sleep }, ...policy } = config.policy;
  const awake = restore ? undoSleepFixes(policy, restore) : policy;
  return withPolicy(config, { ...awake, lastSleep: { ...sleep, endedAt: now.toISOString(), how } });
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
  // Delegation is the owner's trust in managers, not part of a preset, so a preset change keeps it.
  if (prev?.delegation) policy.delegation = structuredClone(prev.delegation);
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
  // A direct set (approve, revoke, Policy page) ends any temporary entry for the cell, so it is never reverted later.
  const temporary = (policy.temporary ?? []).filter((t) => t.row !== row || t.cap !== cap);
  return withPolicy(config, withTemporary({ ...policy, overrides }, temporary));
}

/**
 * Sets one cell until `until` (ISO, in the future), then `finalizeExpiredTemporary` and the hook revert it to the value it
 * had before. Re-setting a temporary cell keeps the original `from`. 409 when the cell already holds `decision`.
 */
export function setTemporary(config: Config, row: string, cap: string, decision: string, until: string, now: Date): Config {
  const end = Date.parse(until);
  if (Number.isNaN(end) || end <= now.getTime()) throw new CliError("temporary: until must be a future ISO time");
  const next = setCell(config, row, cap, decision); // validates row, capability and decision
  const c = cap as Capability, d = decision as Decision;
  const from = config.policy!.temporary?.find((t) => t.row === row && t.cap === c)?.from ?? cellValue(config, row, c)!;
  if (from === d) conflict(`${row}.${cap} is already ${decision}`);
  const policy = next.policy!;
  return withPolicy(next, withTemporary(policy, [...(policy.temporary ?? []), { row, cap: c, decision: d, from, until: new Date(end).toISOString() }]));
}

/**
 * Drops every temporary entry whose `until` has passed; each cell that still holds the temporary value goes back to
 * `from` (a cell the owner changed since, or a removed row, is left alone). Nothing expired → `config` unchanged.
 */
export function finalizeExpiredTemporary(config: Config, now: Date): Config {
  const expired = (t: TemporaryCell) => Date.parse(t.until) <= now.getTime();
  const list = config.policy?.temporary;
  if (!list?.some(expired)) return config;
  let next = config;
  for (const t of list.filter(expired)) {
    if (cellValue(next, t.row, t.cap) === t.decision) next = setCell(next, t.row, t.cap, t.from);
  }
  const policy = next.policy!;
  return withPolicy(next, withTemporary(policy, (policy.temporary ?? []).filter((t) => !expired(t))));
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

/**
 * Merges `patch` (any of enabled, caps, maxTtlMin, managers; `managers: null` drops it) onto the current delegation and
 * stores the full value. 400 on a bad field.
 */
export function setDelegation(config: Config, patch: unknown): Config {
  const policy = requirePolicy(config);
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new CliError("policy.delegation: expected an object");
  const { managers, ...rest } = patch as Record<string, unknown>;
  const next: Record<string, unknown> = { ...delegationOf(policy), ...rest };
  if (managers === null) delete next.managers;
  else if (managers !== undefined) next.managers = managers;
  assertDelegation(next);
  return withPolicy(config, { ...policy, delegation: structuredClone(next) });
}

/** Turns the stored policy back on (writes settings + snapshot again on apply). */
export const enablePolicy = (config: Config): Config => withPolicy(config, { ...requirePolicy(config), enabled: true });

/** Turns the policy off (ending any sleep first, `how: "off"`); the matrix stays in config.json so enable restores it (§5 DELETE). */
export const disablePolicy = (config: Config): Config => {
  const policy = requirePolicy(clearSleep(config, "off", new Date()));
  return withPolicy(config, { ...policy, enabled: false });
};

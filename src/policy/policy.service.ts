import { isAbsolute } from "node:path";
import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { assertDelegation, delegationOf } from "./policy.delegation.ts";
import { assertRow, effectivePolicy } from "./policy.effective.ts";
import { assertExtraPaths, assertExtraPathsMap, chosenExtraPaths, migrateExtraPaths } from "./policy.extrapaths.ts";
import { OWNER_BY, type Overlay } from "./policy.overlays.ts";
import {
  assertCells, assertOverrides, assertTestCommands, CAPABILITIES, DECISIONS, isCapability, isDecision, isPresetName, PRESET_NAMES,
} from "./policy.presets.ts";
import { assertSleep, clockOf, parseUntil, SLEEP_DEFAULT_CONTINUES } from "./policy.sleep.ts";
import { SLEEP_DEFAULT_SCOPE } from "./policy.sleep.constants.ts";
import type { Capability, Decision, PolicyConfig, PresetName, SleepScope } from "./policy.types.ts";

const POLICY_KEYS = new Set([
  "enabled", "preset", "scope", "projectDir", "overrides", "defaultMode", "testCommands", "sleep", "lastSleep", "delegation",
  "workersAskManager", "mainUsesAgentRow", "handbackGuard", "extraPaths",
]);
/** v1 fields v2 drops on read (`migratePolicy`). */
const DROPPED_KEYS = ["escalate", "temporary", "triage", "triageModel", "triageEnabled"];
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

/** 409 while a sleep is set (`update` and other unattended-unsafe steps call this). */
export function assertAwake(config: Config): void {
  if (config.policy?.sleep) conflict(`sleep mode is on until ${clockOf(config.policy.sleep.until)}; run "claude-manager sleep off" first`);
}

/** Throws a 400 CliError unless `policy` is a complete, valid PolicyConfig (used on every write, whoever built it). */
export function assertPolicy(policy: unknown): asserts policy is PolicyConfig {
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) throw new CliError("policy: expected an object");
  const p = policy as Record<string, unknown>;
  const unknown = Object.keys(p).find((k) => !POLICY_KEYS.has(k));
  if (unknown) throw new CliError(`policy: unknown field "${unknown}"`);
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
  if (p.workersAskManager !== undefined && typeof p.workersAskManager !== "boolean") {
    throw new CliError("policy.workersAskManager: expected true or false");
  }
  for (const k of ["mainUsesAgentRow", "handbackGuard"] as const) {
    if (p[k] !== undefined && typeof p[k] !== "boolean") throw new CliError(`policy.${k}: expected true or false`);
  }
  if (p.sleep !== undefined) assertStoredSleep(p.sleep);
  if (p.lastSleep !== undefined) {
    assertStoredSleep(p.lastSleep);
    const last = p.lastSleep as Record<string, unknown>;
    if (typeof last.endedAt !== "string" || Number.isNaN(Date.parse(last.endedAt))) throw new CliError("policy.lastSleep.endedAt: expected an ISO time");
    if (!SLEEP_ENDS.has(last.how as string)) throw new CliError('policy.lastSleep.how: expected "off" or "auto"');
  }
  if (p.delegation !== undefined) assertDelegation(p.delegation);
  if (p.extraPaths !== undefined) assertExtraPathsMap(p.extraPaths);
}

/** A stored window is checked against its own start, so it stays valid after `since`; `restore` only holds a project scope. */
function assertStoredSleep(v: unknown): void {
  assertSleep(v, new Date(Date.parse((v as { since?: string })?.since ?? "")));
  const r = (v as { restore?: unknown }).restore;
  if (r === undefined) return;
  const dir = (r as { scope?: { projectDir?: unknown } } | null)?.scope?.projectDir;
  if (typeof dir !== "string" || !isAbsolute(dir) || Object.keys(r as object).some((k) => k !== "scope")) {
    throw new CliError("sleep.restore: expected { scope: { projectDir } }");
  }
}

/**
 * v1 → v2 (idempotent): drops escalate, triage fields, `delegation.managers`/`enabled` (off = no caps) and the sleep
 * restore's enabled/escalate; turns `protectRecursiveDelete: false` (no `rm -r` settings ask rules) into `delete: "allow"`
 * overrides on every row and drops the key; turns each unexpired temporary allow into an owner
 * overlay, putting its cell back to the value it had before. `overlays` = the ones to add (empty when nothing changed).
 */
export function migratePolicy(config: Config, now: Date, skipped: readonly string[] = []): { config: Config; overlays: Overlay[] } {
  const raw = config.policy as (PolicyConfig & Record<string, unknown>) | undefined;
  if (!raw) return { config, overlays: [] };
  const temporary = Array.isArray(raw.temporary) ? (raw.temporary as unknown as Array<Record<string, unknown>>) : [];
  const policy = structuredClone(raw) as PolicyConfig & Record<string, unknown>;
  for (const k of DROPPED_KEYS) delete policy[k];
  const rmAskOff = policy.protectRecursiveDelete === false;
  delete policy.protectRecursiveDelete;
  if (rmAskOff) {
    const overrides = (policy.overrides = structuredClone(policy.overrides ?? {}));
    for (const { row } of effectivePolicy({ ...config, policy }, skipped)) (overrides[row] ??= {}).delete ??= "allow";
  }
  const d = policy.delegation as Record<string, unknown> | undefined;
  if (d) {
    if (d.enabled === false) d.caps = [];
    delete d.enabled;
    delete d.managers;
  }
  const restore = policy.sleep?.restore as { scope?: { projectDir: string } } | undefined;
  if (policy.sleep && restore) {
    if (restore.scope) policy.sleep.restore = { scope: restore.scope };
    else delete policy.sleep.restore;
  }
  // v2.3.0 ships the steward without paths outside the project: a stored copy of an earlier default is emptied.
  if (policy.extraPaths) policy.extraPaths = migrateExtraPaths(policy.extraPaths);
  let next: Config = { ...config, policy };
  const overlays: Overlay[] = [];
  for (const t of temporary) {
    const row = String(t.row), cap = t.cap as Capability;
    if (!isCapability(cap) || !isDecision(t.from)) continue;
    if (cellValue(next, row, cap, skipped) === t.decision) next = setCell(next, row, cap, t.from, skipped);
    if (t.decision === "allow" && Date.parse(String(t.until)) > now.getTime()) {
      overlays.push({ id: crypto.randomUUID(), row, cap, until: String(t.until), by: OWNER_BY, reason: "Allowed for 24 h (migrated)" });
    }
  }
  return { config: next, overlays };
}

/** The effective decision of one cell; undefined when the row doesn't exist. */
export const cellValue = (config: Config, row: string, cap: Capability, skipped: readonly string[] = []): Decision | undefined =>
  effectivePolicy(config, skipped).find((r) => r.row === row)?.cells[cap].decision;

const withPolicy = (config: Config, policy: PolicyConfig): Config => {
  assertPolicy(policy);
  return { ...structuredClone(config), policy };
};

/**
 * Starts a sleep window for `projectDir` (absolute; the git-root check is the apply layer's). `until` is HH:MM, ISO or
 * empty (default hours). `scope` (default "managers") = who it covers. Only for "all", a project-scope policy moves to
 * user scope for the night (denyInsteadOfPrompting is a user setting) and comes back on wake; "managers" writes nothing
 * machine-wide (the host passes it per spawn). 409 without an enabled policy or while asleep, 400 on bad input.
 */
export function setSleep(
  config: Config, input: { until?: string; maxContinues?: number; projectDir: string; scope?: SleepScope }, now: Date,
): Config {
  const stored = config.policy;
  if (!stored?.enabled) return conflict(SLEEP_NEEDS_POLICY);
  if (stored.sleep) conflict(`sleep mode is already on until ${clockOf(stored.sleep.until)}. Run "claude-manager sleep off" first`);
  const { projectDir: scopeDir, ...policy } = stored;
  const scope = input.scope ?? SLEEP_DEFAULT_SCOPE;
  const restore = scope === "all" && stored.scope === "project" ? { scope: { projectDir: scopeDir! } } : undefined;
  const sleep = {
    since: now.toISOString(), until: parseUntil(input.until, now), projectDir: input.projectDir,
    maxContinues: input.maxContinues ?? SLEEP_DEFAULT_CONTINUES, scope, ...(restore ? { restore } : {}),
  };
  assertSleep(sleep, now);
  return withPolicy(config, restore ? { ...policy, scope: "user", sleep } : { ...stored, sleep });
}

/** Ends the sleep: `sleep` → `lastSleep` with `endedAt` and `how`, putting a project scope back. No sleep → unchanged. */
export function clearSleep(config: Config, how: "off" | "auto", now: Date): Config {
  if (!config.policy?.sleep) return config;
  const { sleep: { restore, ...sleep }, ...policy } = config.policy;
  const awake: PolicyConfig = restore?.scope ? { ...policy, scope: "project", projectDir: restore.scope.projectDir } : policy;
  return withPolicy(config, { ...awake, lastSleep: { ...sleep, endedAt: now.toISOString(), how } });
}

/** `clearSleep(…, "auto")` once `until` has passed; otherwise `config` unchanged. */
export const finalizeExpiredSleep = (config: Config, now: Date): Config =>
  config.policy?.sleep && Date.parse(config.policy.sleep.until) <= now.getTime() ? clearSleep(config, "auto", now) : config;

/**
 * Sets the preset and scope and turns the policy on. Resets overrides (§7). `defaultMode`/`testCommands` left out keep
 * their stored value; `projectDir` is required for project scope. Sleep, delegation and the owner switches survive.
 */
export function applyPreset(
  config: Config, preset: PresetName, scope: "user" | "project",
  extra: { projectDir?: string; defaultMode?: "acceptEdits" | null; testCommands?: string[] } = {},
): Config {
  const prev = config.policy;
  const policy: PolicyConfig = { enabled: true, preset, scope, overrides: {} };
  if (scope === "project") policy.projectDir = extra.projectDir;
  const defaultMode = extra.defaultMode !== undefined ? extra.defaultMode : prev?.defaultMode;
  if (defaultMode !== undefined) policy.defaultMode = defaultMode;
  const testCommands = extra.testCommands ?? prev?.testCommands;
  if (testCommands !== undefined) policy.testCommands = [...testCommands];
  if (prev?.sleep) policy.sleep = structuredClone(prev.sleep);
  if (prev?.lastSleep) policy.lastSleep = structuredClone(prev.lastSleep);
  if (prev?.delegation) policy.delegation = structuredClone(prev.delegation);
  if (prev?.mainUsesAgentRow !== undefined) policy.mainUsesAgentRow = prev.mainUsesAgentRow;
  if (prev?.workersAskManager !== undefined) policy.workersAskManager = prev.workersAskManager;
  if (prev?.handbackGuard !== undefined) policy.handbackGuard = prev.handbackGuard;
  if (prev?.extraPaths) policy.extraPaths = structuredClone(prev.extraPaths);
  return withPolicy(config, policy);
}

// Below, `skipped` = the presets install left out (`skippedPresets` of the manifest): they have no row, so setting one is refused.

/** Throws unless `row.cap` exists; returns the capability. */
export function assertCell(config: Config, row: string, cap: string, skipped: readonly string[] = []): Capability {
  assertRow(config, row, skipped);
  if (!isCapability(cap)) throw new CliError(`unknown capability "${cap}". Known: ${CAPABILITIES.join(", ")}`);
  return cap;
}

/**
 * Sets one cell. A value equal to the preset drops the override, so the cell reads `source: "preset"` again;
 * `default` is a real value ("no hook decision"), not "back to preset".
 */
export function setCell(config: Config, row: string, cap: string, decision: string, skipped: readonly string[] = []): Config {
  const policy = requirePolicy(config);
  const c = assertCell(config, row, cap, skipped);
  if (!isDecision(decision)) throw new CliError(`bad decision "${decision}". Use ${DECISIONS.join(", ")}`);
  assertCells({ [c]: decision }, row);
  const base = effectivePolicy({ ...config, policy: { ...policy, overrides: {} } }).find((r) => r.row === row)!.cells;
  const overrides = structuredClone(policy.overrides);
  const cells: Partial<Record<Capability, Decision>> = Object.hasOwn(overrides, row) ? overrides[row]! : {};
  if (base[c].decision === decision) delete cells[c];
  else cells[c] = decision;
  if (Object.keys(cells).length) overrides[row] = cells;
  else delete overrides[row];
  return withPolicy(config, { ...policy, overrides });
}

/** Replaces all overrides; every row must exist. A skipped row's `stored` cells sent back unchanged pass (the page echoes them), and stay inert. */
export function setOverrides(config: Config, overrides: unknown, skipped: readonly string[] = [], stored: PolicyConfig["overrides"] = {}): Config {
  const policy = requirePolicy(config);
  assertOverrides(overrides);
  for (const [row, cells] of Object.entries(overrides)) {
    if (!(skipped.includes(row) && Object.hasOwn(stored, row) && Bun.deepEquals(stored[row], cells))) assertRow(config, row, skipped);
  }
  return withPolicy(config, { ...policy, overrides: structuredClone(overrides) });
}

/** Replaces the test command list (null = back to the defaults). */
export function setTestCommands(config: Config, testCommands: unknown): Config {
  const { testCommands: _old, ...policy } = requirePolicy(config);
  if (testCommands === null) return withPolicy(config, policy);
  assertTestCommands(testCommands);
  return withPolicy(config, { ...policy, testCommands: [...testCommands] });
}

/** Sets one row's `extraPaths` globs ([] = none); null drops the override, back to the default, which is none. 404 for an unknown row. */
export function setExtraPaths(config: Config, row: string, globs: unknown, skipped: readonly string[] = []): Config {
  const policy = requirePolicy(config);
  assertRow(config, row, skipped);
  const extraPaths = structuredClone(policy.extraPaths ?? {});
  if (globs === null) delete extraPaths[row];
  else {
    assertExtraPaths(globs, row);
    extraPaths[row] = chosenExtraPaths(globs);
  }
  const { extraPaths: _old, ...rest } = policy;
  return withPolicy(config, Object.keys(extraPaths).length ? { ...rest, extraPaths } : rest);
}

/**
 * Turns `policy.workersAskManager` on or off. On: a worker's Ask and permission prompts are denied with a report-to-your-
 * manager message (hook and host). Off: the hook returns ask and the owner's dialog or host approvals answer, as in v1.
 */
export const setWorkersAskManager = (config: Config, on: boolean): Config =>
  withPolicy(config, { ...requirePolicy(config), workersAskManager: on });

/** Turns `policy.mainUsesAgentRow` on or off: a main session started as a role reads that role's row, or always main. */
export const setMainUsesAgentRow = (config: Config, on: boolean): Config =>
  withPolicy(config, { ...requirePolicy(config), mainUsesAgentRow: on });

/** Turns `policy.handbackGuard` on or off: the Stop hook pushes a manager back once when it asks for a cap it is allowed. */
export const setHandbackGuard = (config: Config, on: boolean): Config =>
  withPolicy(config, { ...requirePolicy(config), handbackGuard: on });

/** Merges `patch` (caps and/or maxTtlMin) onto the current delegation and stores the full value. 400 on a bad field. */
export function setDelegation(config: Config, patch: unknown): Config {
  const policy = requirePolicy(config);
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new CliError("policy.delegation: expected an object");
  const next = { ...delegationOf(policy), ...(patch as Record<string, unknown>) };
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

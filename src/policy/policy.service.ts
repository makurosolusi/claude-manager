import { isAbsolute } from "node:path";
import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { assertDelegation, delegationOf } from "./policy.delegation.ts";
import { assertRow, effectivePolicy } from "./policy.effective.ts";
import { assertOverrides, assertTestCommands, CAPABILITIES, DECISIONS, isCapability, isDecision, isProtect, PROTECT_MODES } from "./policy.presets.ts";
import { assertSleep, clockOf, parseFor, parseUntil, SLEEP_DEFAULT_CONTINUES } from "./policy.sleep.ts";
import { SLEEP_DEFAULT_SCOPE } from "./policy.sleep.constants.ts";
import type { Capability, Decision, PolicyConfig, Protect, SleepScope } from "./policy.types.ts";
import { assertPresets } from "./preset.check.ts";

const POLICY_KEYS = new Set(["enabled", "protect", "scope", "projectDir", "overrides", "testCommands", "sleep", "lastSleep", "delegation", "presets"]);
const SLEEP_ENDS = new Set(["off", "auto"]);
const NOT_INSTALLED = 'claude-manager is not set up yet. Run "claude-manager install"';

/** Throws the 409 CliError used for state conflicts (no policy yet, source-run hook). */
export const conflict = (msg: string): never => {
  throw new CliError(msg, 1, "conflict");
};

/** The stored policy; 409 when it was never set up. */
export function requirePolicy(config: Config): PolicyConfig {
  if (!config.policy) conflict(NOT_INSTALLED);
  return config.policy!;
}

/** 409 while a sleep is set (`update` and other unattended-unsafe steps call this); a 2.x sleep is ended by the migration instead. */
export function assertAwake(config: Config): void {
  if (config.policy?.protect && config.policy.sleep) conflict(`sleep mode is on until ${clockOf(config.policy.sleep.until)}; run "claude-manager sleep off" first`);
}

/** Throws a 400 CliError unless `policy` is a complete, valid PolicyConfig (used on every write, whoever built it). */
export function assertPolicy(policy: unknown): asserts policy is PolicyConfig {
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) throw new CliError("policy: expected an object");
  const p = policy as Record<string, unknown>;
  const unknown = Object.keys(p).find((k) => !POLICY_KEYS.has(k));
  if (unknown) throw new CliError(`policy: unknown field "${unknown}"`);
  if (typeof p.enabled !== "boolean") throw new CliError("policy.enabled: expected true or false");
  if (!isProtect(p.protect)) throw new CliError(`unknown protection "${String(p.protect)}". Use ${PROTECT_MODES.join(", ")}`);
  if (p.scope !== "user" && p.scope !== "project") throw new CliError(`invalid scope "${String(p.scope)}": use "user" or "project"`);
  if (p.scope === "project" && (typeof p.projectDir !== "string" || !isAbsolute(p.projectDir))) {
    throw new CliError("project scope policy needs an absolute project directory (the git root)");
  }
  if (p.scope === "user" && p.projectDir !== undefined) throw new CliError("projectDir is only valid with project scope");
  assertOverrides(p.overrides);
  if (p.testCommands !== undefined) assertTestCommands(p.testCommands);
  if (p.sleep !== undefined) assertStoredSleep(p.sleep);
  if (p.lastSleep !== undefined) {
    assertStoredSleep(p.lastSleep);
    const last = p.lastSleep as Record<string, unknown>;
    if (typeof last.endedAt !== "string" || Number.isNaN(Date.parse(last.endedAt))) throw new CliError("policy.lastSleep.endedAt: expected an ISO time");
    if (!SLEEP_ENDS.has(last.how as string)) throw new CliError('policy.lastSleep.how: expected "off" or "auto"');
  }
  if (p.delegation !== undefined) assertDelegation(p.delegation);
  if (p.presets !== undefined) assertPresets(p.presets);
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
 * 2.x → 3 (idempotent; a policy with `protect` is returned as is): protection starts off, the cells the owner set are
 * kept, a sleep in progress ends, and presets, flags and `extraPaths` are dropped. A 2.x policy existed only because its
 * owner picked a preset, so it gets an empty `presets`: picked, never moved to the default mode. `notice` = the one line to show.
 */
export function migratePolicy(config: Config, now: Date): { config: Config; notice?: string } {
  const old = config.policy as (PolicyConfig & Record<string, unknown>) | undefined;
  if (!old || old.protect !== undefined) return { config };
  const policy = Object.fromEntries(Object.entries(structuredClone(old)).filter(([k]) => POLICY_KEYS.has(k))) as unknown as PolicyConfig;
  policy.protect = "off";
  policy.presets ??= { custom: [] };
  policy.overrides ??= {};
  const d = policy.delegation as Record<string, unknown> | undefined;
  if (d) {
    if (d.enabled === false) d.caps = [];
    delete d.enabled;
    delete d.managers;
  }
  const kept = Object.values(policy.overrides).reduce((n, cells) => n + Object.keys(cells).length, 0);
  const next = clearSleep({ ...config, policy }, "off", now);
  const gone = old.extraPaths && Object.keys(old.extraPaths as object).length ? " Paths set with set-paths are no longer needed and were removed." : "";
  return { config: next, notice: `The old strict/balanced/autonomous presets are gone; ${kept} cell(s) you set by hand were kept.${policy.sleep ? " Sleep mode was ended." : ""}${gone}` };
}

/** The effective decision of one cell; undefined when the row doesn't exist. */
export const cellValue = (config: Config, row: string, cap: Capability, skipped: readonly string[] = []): Decision | undefined =>
  effectivePolicy(config, skipped).find((r) => r.row === row)?.cells[cap].decision;

const withPolicy = (config: Config, policy: PolicyConfig): Config => {
  assertPolicy(policy);
  return { ...structuredClone(config), policy };
};

/** Sets the protection mode, turning the policy on (created at `where` when there is none; the stored scope wins). */
export function setProtect(config: Config, protect: Protect, where: { scope: "user" | "project"; projectDir?: string } = { scope: "user" }): Config {
  return withPolicy(config, { overrides: {}, ...where, ...config.policy, enabled: true, protect });
}

/** The sleep end: `for` (a length) or `until` (a time, a date or off), never both. */
function sleepEnd(input: { until?: string; for?: string }, now: Date): string {
  if (input.for?.trim() && input.until?.trim()) throw new CliError("sleep: give --for or --until, not both");
  return input.for?.trim() ? parseFor(input.for, now) : parseUntil(input.until, now);
}

/**
 * Starts a sleep window for `projectDir` (absolute; the git-root check is the apply layer's). `until` is HH:MM, ISO or
 * empty (default hours). `scope` (default "managers") = who it covers. Only for "all", a project-scope policy moves to
 * user scope for the night (denyInsteadOfPrompting is a user setting) and comes back on wake; "managers" writes nothing
 * machine-wide (the host passes it per spawn). 409 without an enabled policy, 400 on bad input. While asleep, `until`/`for` extend or change the end (409 without either).
 */
export function setSleep(
  config: Config, input: { until?: string; for?: string; maxContinues?: number; projectDir: string; scope?: SleepScope; by?: string; reason?: string }, now: Date,
): Config {
  const stored = config.policy;
  if (!stored?.enabled) return conflict(NOT_INSTALLED);
  if (stored.sleep) {
    // A renewal: only the end (and the budget, when given) changes; since keeps today's continue counts, the project, scope and the starter (`by`, `reason`) stay.
    if (!input.until?.trim() && !input.for?.trim()) conflict(`sleep mode is already on until ${clockOf(stored.sleep.until)}. Pass --until, --for or --until off to change the end, or run "claude-manager sleep off"`);
    const sleep = { ...stored.sleep, until: sleepEnd(input, now), ...(input.maxContinues === undefined ? {} : { maxContinues: input.maxContinues }) };
    assertSleep(sleep, now);
    return withPolicy(config, { ...stored, sleep });
  }
  const { projectDir: scopeDir, ...policy } = stored;
  const scope = input.scope ?? SLEEP_DEFAULT_SCOPE;
  const restore = scope === "all" && stored.scope === "project" ? { scope: { projectDir: scopeDir! } } : undefined;
  const sleep = {
    since: now.toISOString(), until: sleepEnd(input, now), projectDir: input.projectDir,
    maxContinues: input.maxContinues ?? SLEEP_DEFAULT_CONTINUES, scope, ...(restore ? { restore } : {}),
    ...(input.by ? { by: input.by } : {}), ...(input.reason ? { reason: input.reason } : {}),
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

// Below, `skipped` = the presets install left out (`skippedPresets` of the manifest): they have no row, so setting one is refused.

/** Throws unless `row.cap` exists; returns the capability. */
export function assertCell(config: Config, row: string, cap: string, skipped: readonly string[] = []): Capability {
  assertRow(config, row, skipped);
  if (!isCapability(cap)) throw new CliError(`unknown capability "${cap}". Known: ${CAPABILITIES.join(", ")}`);
  return cap;
}

/** Sets one cell; it is stored whatever the mode's rule says, so it outlives a mode change. "default" clears it. */
export function setCell(config: Config, row: string, cap: string, decision: string, skipped: readonly string[] = []): Config {
  const policy = requirePolicy(config);
  const c = assertCell(config, row, cap, skipped);
  if (!isDecision(decision)) throw new CliError(`bad decision "${decision}". Use ${DECISIONS.join(", ")}`);
  const overrides = structuredClone(policy.overrides);
  const cells: Partial<Record<Capability, Decision>> = Object.hasOwn(overrides, row) ? overrides[row]! : {};
  if (decision === "default") delete cells[c];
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

/** Merges `patch` (caps and/or maxTtlMin) onto the current delegation and stores the full value. 400 on a bad field. */
export function setDelegation(config: Config, patch: unknown): Config {
  const policy = requirePolicy(config);
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new CliError("policy.delegation: expected an object");
  const next = { ...delegationOf(policy), ...(patch as Record<string, unknown>) };
  assertDelegation(next);
  return withPolicy(config, { ...policy, delegation: structuredClone(next) });
}
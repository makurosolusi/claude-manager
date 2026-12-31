import { existsSync, statSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { realPath } from "../storage/path.real.ts";
import { CliError } from "../cli.error.ts";
import { checkPolicy } from "../commands/doctor.policy.ts";
import { type ConfigBuild, StaleConfigError, withConfigLock } from "../config/config.apply.ts";
import { type Config, configPath, loadConfig, storedConfig } from "../config/config.store.ts";
import { backupPath, loadManifest, type Manifest, type PolicyRecord, saveManifest, skippedPresets } from "../install/install.manifest.ts";
import { parseSettings, readText, resolveTarget } from "../install/install.target.ts";
import { getKey, type Settings } from "../install/settings.merge.ts";
import { type HookGroup, sameCommand } from "../install/settings.hooks.ts";
import {
  applyPolicySettings, type ListChange, planPolicy, type PolicyDesired, policySettingsPath, type PolicySettingsRecord,
  revertPolicySettings,
} from "../install/settings.lists.ts";
import { sha256, writeJson } from "../storage/json.file.ts";
import { effectivePolicy } from "./policy.effective.ts";
import { policySnapshotPath } from "./policy.paths.ts";
import { compileSnapshot, desiredSettings } from "./policy.compile.ts";
import { HOOK_ARGS } from "./policy.hook.ts";
import { blockingKeys, managedSettingsPaths } from "./policy.managed.ts";
import type { Caller } from "../control/control.caller.ts";
import { assertOwnerLoosens } from "./policy.owner.ts";
import { assertPolicy, clearSleep, conflict, finalizeExpiredSleep, migratePolicy, setProtect, setSleep } from "./policy.service.ts";
import { syncPresets } from "./preset.service.ts";
import { type FactDeps, presetFacts } from "./preset.facts.ts";
import { disownEditedMode, disownOldMode, neverPicked, startLine, startOnDefault, yieldPreset } from "./preset.settings.ts";
import { pruneSleeps } from "./sleep.store.ts";
import type { ActivePreset, PolicyRow, PolicySnapshot, Protect, SleepScope } from "./policy.types.ts";

/** One planned settings change in one file (§5 `SettingsChange`). */
export type SettingsChange = { path: string } & ListChange;

/** Everything an apply would write; preview returns it, apply writes exactly it. */
export interface PolicyPlan {
  /** The file the policy lives in after apply; null = no policy settings anywhere (disabled, never applied). */
  settingsPath: string | null;
  changes: SettingsChange[];
  hook: HookGroup | null;
  /** Written to `compiledPath`; null = removed (disabled). */
  snapshot: PolicySnapshot | null;
  compiledPath: string;
  rows: PolicyRow[];
  /** If-Match value for the apply: sha256(config.json text + "\0" + target settings text). */
  etag: string;
}

export interface PolicyApplyResult { config: Config; plan: PolicyPlan; etag: string }

const NOTHING: PolicyDesired = { entries: [], hook: null, keys: {} };

/** §5 etag: config.json and the target settings file; a hand edit to either between preview and apply → 412. */
export const policyEtag = (configText: string | undefined, settingsText: string | undefined): string =>
  sha256(`${configText ?? "none"}\0${settingsText ?? "none"}`);

/**
 * The settings file a state's etag covers: the stored policy's target (enabled or disabled, so an enable after a
 * disable still sees edits to it), else the file the policy was last written to, else none.
 */
const etagSettingsPath = (config: Config, manifest: Manifest): string | undefined =>
  config.policy ? policySettingsPath(config.policy.scope, config.policy.projectDir) : manifest.policy?.settingsPath;

/** Etag of the current state; GET returns it, and every write accepts it (§5). */
export async function currentEtag(config: Config, manifest: Manifest, configText?: string): Promise<string> {
  const path = etagSettingsPath(config, manifest);
  return policyEtag(configText ?? (await readText(configPath())), path ? await readText(path) : undefined);
}

/** Settings text + parsed object; an unparsable file is 409 (`fix <path> first`), not a bad request. */
async function readSettings(path: string): Promise<{ raw: string | undefined; settings: Settings }> {
  const raw = await readText(path);
  try {
    return { raw, settings: parseSettings(raw, path) };
  } catch (err) {
    throw new CliError(`${(err as Error).message}. Fix ${path} first`, 1, "conflict");
  }
}

/** Settings file for an enabled policy; 400 unless projectDir is a git root, 409 without an install in that scope. */
function targetPath(next: Config, manifest: Manifest): string {
  const { scope, projectDir } = next.policy!;
  if (scope === "project" && !existsSync(join(projectDir!, ".git"))) {
    throw new CliError(`${projectDir} is not a git root: project scope policy must live at the repository root`);
  }
  const installPath = scope === "user" ? resolveTarget("user").settingsPath : join(projectDir!, ".claude", "settings.json");
  if (!manifest.installs[installPath]) {
    throw new CliError(`claude-manager is not installed in ${scope} scope. Run "claude-manager install --scope ${scope}" first`, 1, "conflict");
  }
  return policySettingsPath(scope, projectDir);
}

/** A `claude-manager … hook pre-tool-use` handler, whatever binary or bun flags it was applied with. */
const isPolicyHandler = (h: { args?: unknown } | undefined) =>
  Array.isArray(h?.args) && Bun.deepEquals(h.args.slice(-HOOK_ARGS.length), [...HOOK_ARGS]);

/**
 * Our hook group as the file holds it: when the recorded group is gone but one with the same command + args is there
 * (hand-edited), or else any group with a policy handler (an older matcher, a source-run or moved binary), that one
 * is treated as ours, so the re-apply replaces it instead of appending a duplicate.
 */
function adoptEditedHook(settings: Settings, prior: PolicySettingsRecord | undefined): PolicySettingsRecord | undefined {
  const group = prior?.hook?.group as HookGroup | undefined;
  const groups = getKey(settings, "hooks.PreToolUse");
  if (!prior || !group || !Array.isArray(groups) || groups.some((g) => Bun.deepEquals(g, group))) return prior;
  const ours = group.hooks?.[0];
  const hooksOf = (g: unknown) => (Array.isArray((g as HookGroup)?.hooks) ? (g as HookGroup).hooks : []);
  // Only `… hook pre-tool-use` groups qualify, so a sleep group (`hook sleep`) is never adopted as the main group.
  const candidates = groups.filter((g) => hooksOf(g).some(isPolicyHandler));
  const edited = candidates.find((g) => hooksOf(g).some((h) => sameCommand(h, ours)))
    ?? candidates[0];
  return edited ? { ...prior, hook: { group: edited } } : prior;
}

/** What reverting `prior` changes (pure plan on a copy; the write itself is `revertPolicySettings`). */
function revertChanges(prior: PolicySettingsRecord, settings: Settings): SettingsChange[] {
  const { changes } = planPolicy(structuredClone(settings), NOTHING, prior);
  const keys = Object.entries(prior.keys).map(([list, rec]) => ({ op: "set" as const, list, value: rec.prev }));
  return [...changes, ...keys].map((c) => ({ path: prior.settingsPath, ...c }));
}

interface Planned {
  plan: PolicyPlan;
  /** Enable: settings to write, and the (possibly adopted) prior record. */
  write?: { path: string; desired: PolicyDesired; prior?: PolicySettingsRecord };
  /** Policy settings to revert first: the whole policy (disable) or its old file (scope moved). */
  revert?: PolicyRecord;
}

/** `devHook`: the `--dev-hook` opt-in for a source-run hook (policy.hook.ts `hookCommand`). */
export interface PolicyWriteOpts { devHook?: boolean }

async function planChange(next: Config, manifest: Manifest, configText: string | undefined, opts: PolicyWriteOpts): Promise<Planned> {
  if (next.policy !== undefined) assertPolicy(next.policy);
  const prior = manifest.policy;
  const base = { compiledPath: policySnapshotPath(), rows: effectivePolicy(next, skippedPresets(manifest)), hook: null, snapshot: null };
  if (!next.policy?.enabled) {
    if (!prior) return { plan: { ...base, settingsPath: null, changes: [], etag: policyEtag(configText, undefined) } };
    const { raw, settings } = await readSettings(prior.settingsPath);
    const plan = { ...base, settingsPath: prior.settingsPath, changes: revertChanges(prior, settings), etag: policyEtag(configText, raw) };
    return { plan, revert: prior };
  }
  const path = targetPath(next, manifest);
  const moved = prior && prior.settingsPath !== path ? prior : undefined;
  const changes = moved ? revertChanges(moved, (await readSettings(moved.settingsPath)).settings) : [];
  const { raw, settings } = await readSettings(path);
  const write = { path, desired: desiredSettings(next.policy, undefined, opts.devHook), prior: moved ? undefined : disownEditedMode(adoptEditedHook(settings, prior), settings) };
  const dry = await applyPolicySettings(path, write.desired, write.prior, { dryRun: true });
  changes.push(...dry.changes.map((c) => ({ path, ...c })));
  const plan = {
    ...base, settingsPath: path, changes, hook: write.desired.hook, snapshot: compileSnapshot(next, manifest), etag: policyEtag(configText, raw),
  };
  return { plan, write, revert: moved };
}

/** Migrates a 2.x policy and ends an expired sleep; preview and apply both plan from this. */
const finalizeExpired = (config: Config, now: Date): Config => finalizeExpiredSleep(migratePolicy(config, now).config, now);

/** What `applyPolicy` would write for `next`; writes nothing. */
export async function previewPolicy(next: Config, opts: PolicyWriteOpts = {}): Promise<PolicyPlan> {
  const manifest = disownOldMode(next, await loadManifest());
  return (await planChange(finalizeExpired(next, new Date()), manifest, await readText(configPath()), opts)).plan;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Puts `text` back at `path` atomically (undefined = no file); skips a file that already holds it (e.g. a read-only dir). */
async function restoreText(path: string, text: string | undefined): Promise<void> {
  if ((await readText(path)) === text) return;
  if (text === undefined) return void (await rm(path, { force: true }));
  const tmp = `${path}.${process.pid}.restore.tmp`;
  try {
    await Bun.write(tmp, text);
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

/** Restores every touched file to its pre-apply bytes; the original error always survives. */
async function rollback(err: unknown, before: Map<string, string | undefined>): Promise<Error> {
  const failures: string[] = [];
  for (const [path, text] of before) await restoreText(path, text).catch((e: unknown) => failures.push(`restore ${path}: ${message(e)}`));
  if (!failures.length && err instanceof CliError) return err;
  const suffix = failures.length ? `; rollback failed: ${failures.join("; ")}` : "";
  return new Error(`apply policy: ${message(err)}${suffix}`, { cause: err });
}

/**
 * Under the config lock: load config + manifest, build `next`, plan (pure), check the etag against the plan's
 * (it covers the target settings file, so it needs the plan), then write snapshot → settings → config → manifest.
 * Any failure restores the snapshot, settings and config bytes; the manifest is written last, atomically.
 */
export function applyPolicy(build: ConfigBuild, opts: PolicyWriteOpts & { expectedEtag?: string; now?: Date; /** Who asked; absent = the owner's page or the host. */ caller?: Caller } = {}): Promise<PolicyApplyResult> {
  return withConfigLock(async () => {
    const cfgPath = configPath();
    const configText = await readText(cfgPath);
    const config = await loadConfig();
    const manifest = disownOldMode(config, await loadManifest());
    const stateEtag = await currentEtag(config, manifest, configText);
    // Every write migrates 2.x and ends an expired sleep first, so it is never compiled back into denyInsteadOfPrompting.
    const now = opts.now ?? new Date();
    const migration = migratePolicy(config, now);
    const current = await yieldPreset(migration.config, manifest);
    const next = finalizeExpired(syncPresets(await build(current, structuredClone(manifest)), current), now);
    await assertOwnerLoosens(current, next, opts.caller, now);
    const { plan, write, revert } = await planChange(next, manifest, configText, opts);
    // The state etag (GET, or a previous write) or this plan's etag (a preview of this exact change, which also covers a new target file).
    const expected = opts.expectedEtag;
    if (expected !== undefined && expected !== stateEtag && expected !== plan.etag) throw new StaleConfigError();

    const paths = [plan.compiledPath, revert?.compiledPath, revert?.settingsPath, write?.path, cfgPath].filter((p): p is string => !!p);
    const before = new Map<string, string | undefined>();
    for (const p of new Set(paths)) before.set(p, await readText(p));
    const changes = plan.changes.filter((c) => c.path !== write?.path);
    try {
      if (write) await writeJson(plan.compiledPath, plan.snapshot);
      if (revert) await revertPolicySettings(revert);
      if (revert && !write) await rm(revert.compiledPath, { force: true });
      if (write) {
        const applied = await applyPolicySettings(write.path, write.desired, write.prior);
        changes.push(...applied.changes.map((c) => ({ path: write.path, ...c })));
        manifest.policy = { ...applied.record, compiledPath: plan.compiledPath, appliedAt: new Date().toISOString() };
      } else delete manifest.policy;
      if (JSON.stringify(next) !== JSON.stringify(config)) {
        if (configText !== undefined) await Bun.write(backupPath("config.json"), configText);
        await writeJson(cfgPath, storedConfig(next));
      }
      if (write || revert) await saveManifest(manifest);
    } catch (err) {
      throw await rollback(err, before);
    }
    if (migration.notice) process.stderr.write(`claude-manager: ${migration.notice}\n`);
    const etag = await currentEtag(next, manifest);
    return { config: next, plan: { ...plan, changes, etag }, etag };
  });
}

export const PROTECTION_LINE: Record<Protect, string> = {
  off: "Protection is off: agents can do anything your Claude Code mode allows. Turn it on: claude-manager protect ask",
  ask: "Protection: ask. Push/release, deleting folders and secret files ask you first. Turn it off: claude-manager protect off",
  manager: "Protection: manager. Workers need their manager's grant for push/release, deleting folders and secret files; your own session asks you. Turn it off: claude-manager protect off",
};

/** New policy home: user scope when installed there, else the first project install at a git root; null = nowhere. */
export function policyHome(manifest: Manifest): { scope: "user" | "project"; projectDir?: string } | null {
  const installs = Object.values(manifest.installs);
  if (installs.some((i) => i.scope === "user")) return { scope: "user" };
  const dir = installs.map((i) => dirname(dirname(i.settingsPath))).find((d) => existsSync(join(d, ".git")));
  return dir ? { scope: "project", projectDir: dir } : null;
}

/**
 * Install and update: creates the policy (off) when there is none, migrates a 2.x one, re-applies any other. A policy nobody
 * picked a mode for starts without asking. Returns the line to show.
 */
export async function ensurePolicy(deps: FactDeps = {}): Promise<string> {
  let was: ActivePreset | undefined;
  const { config } = await applyPolicy(async (c, m) => {
    was = c.policy?.presets?.active;
    const home = policyHome(m);
    const facts = () => presetFacts(deps); // read only when a mode is about to be set: it asks Claude Code for its version
    if (c.policy) return neverPicked(c.policy) ? startOnDefault(c, facts, "moved") : c;
    return home ? startOnDefault(setProtect(c, "off", home), facts, "fresh") : c;
  });
  const active = config.policy?.presets?.active;
  const line = PROTECTION_LINE[config.policy?.enabled ? config.policy.protect : "off"];
  return active && !Bun.deepEquals(active, was) ? `${line}\n${startLine(active)}` : line;
}

/** 409 unless the stored policy is enforced: no managed-settings block, no drift (spec PLAN/09 §2.3; same inputs as the API status). */
async function assertEnforced(config: Config, manifest: Manifest, managed: string[]): Promise<void> {
  for (const path of managed.filter((p) => existsSync(p))) {
    const keys = blockingKeys(parseSettings(await readText(path), path));
    if (keys.length) conflict(`Blocked by your organization's managed settings (${path} sets ${keys.join(", ")}): ask your administrator`);
  }
  const fix = 'Run "claude-manager install"';
  if (!manifest.policy) conflict(`policy is not enforced: policy is on in config.json but was never written to settings. ${fix}`);
  const failed = (await checkPolicy(config, manifest, { managed: [] })).find((c) => c.ok === false);
  if (failed) conflict(`policy is not enforced: ${failed.label}. ${fix}`);
}

/** 400 unless `dir` is an absolute, existing directory (a git repo is not required); returns its realpath. */
function projectRootOf(dir: string): string {
  if (!isAbsolute(dir) || !existsSync(dir) || !statSync(dir).isDirectory()) throw new CliError(`${dir} is not an existing absolute directory: sleep mode needs a project folder`);
  return realPath(dir);
}

export interface SleepOnInput { until?: string; for?: string; maxContinues?: number; projectDir: string; scope?: SleepScope; by?: string; reason?: string }
type SleepWriteOpts = PolicyWriteOpts & { expectedEtag?: string; now?: Date; caller?: Caller; /** test-only override */ managed?: string[] };

/** Starts sleep mode through `applyPolicy` (409 preconditions, 400 bad input), then prunes old reports (warning on failure). */
export async function sleepOn(input: SleepOnInput, opts: SleepWriteOpts = {}): Promise<PolicyApplyResult> {
  const now = opts.now ?? new Date();
  const result = await applyPolicy(async (config, manifest) => {
    if (config.policy?.enabled) await assertEnforced(config, manifest, opts.managed ?? managedSettingsPaths());
    return setSleep(config, { ...input, projectDir: projectRootOf(input.projectDir) }, now);
  }, { ...opts, now });
  try {
    pruneSleeps();
  } catch (err) {
    process.stderr.write(`claude-manager: warning: sleep is on, but pruning old sleep reports failed: ${message(err)}\n`);
  }
  return result;
}

/** Ends sleep mode (also after `until`) through `applyPolicy`; 409 when no sleep is set. */
export function sleepOff(opts: SleepWriteOpts = {}): Promise<PolicyApplyResult> {
  const now = opts.now ?? new Date();
  return applyPolicy((config) => {
    if (!config.policy?.sleep) conflict('sleep mode is not on. Start it with "claude-manager sleep on"');
    return clearSleep(config, "off", now);
  }, { ...opts, now });
}

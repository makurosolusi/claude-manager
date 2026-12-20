import { readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { install, reapplyAll, refreshPolicySnapshot } from "../install/install.service.ts";
import { backupPath, loadManifest, type Manifest } from "../install/install.manifest.ts";
import { readText } from "../install/install.target.ts";
import type { Caller } from "../control/control.caller.ts";
import { assertOwnerLoosens } from "../policy/policy.owner.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { sha256, writeJson } from "../storage/json.file.ts";
import { appendEvent } from "../events/events.log.ts";
import { assertNoForeignAgents, desiredProjectAgents, planProjectAgents, syncProjectAgents } from "../divisions/divisions.agent.ts";
import { withDefaultSnapshot } from "../divisions/divisions.service.ts";
import { configEvents } from "./config.events.ts";
import { type Config, configPath, loadConfig, storedConfig } from "./config.store.ts";

/** Config backups kept in the backups dir; older ones are deleted on the next apply. Install backups are never pruned. */
export const MAX_CONFIG_BACKUPS = 20;
const CONFIG_BACKUP_SUFFIX = "-config.json";

/** Optimistic-concurrency failure: config.json changed since the caller read it. The API maps it to 412 (reason stays "conflict"). */
export class StaleConfigError extends CliError {
  constructor() {
    super("config changed outside this page; reload", 1, "conflict");
  }
}

/** sha256 of the config.json text, or "none" when the file does not exist. */
export const configEtag = (text: string | undefined): string => (text === undefined ? "none" : sha256(text));

/** Throws StaleConfigError unless config.json still hashes to `expected`. */
export async function assertEtag(expected: string): Promise<void> {
  if (configEtag(await readText(configPath())) !== expected) throw new StaleConfigError();
}

/** Builds the next config from the freshly loaded one; runs under the config lock. */
export type ConfigBuild = (config: Config, manifest: Manifest) => Config | Promise<Config>;

export interface ApplyOptions {
  /** If-Match etag: checked under the lock, so two writers on the same etag can't both win. */
  expectedEtag?: string;
  /** Return without writing (no backup, no re-apply) when the build changed nothing. */
  skipUnchanged?: boolean;
  /** Who asked, for a change that can drop a role's cells; absent = the owner's page or the host. */
  caller?: Caller;
  /** Runs last, still under the lock, once config.json holds the result (also when nothing changed). It must not write config. If it throws, the save still stands: it is logged, never reported as a failed save (a retry would apply the change twice). */
  underLock?: () => Promise<void>;
  /** Replace an `agent` the owner set in a project's settings.local.json when a project default changes it. */
  forceAgentSetting?: boolean;
}

export interface ApplyResult { applied: number; config: Config; etag: string }

/** Cross-process lock file guarding config.json, manifest.json and the policy snapshot. The PreToolUse hook never takes it. */
export const configLockPath = () => join(appDir(), "config.lock");

let tail: Promise<unknown> = Promise.resolve();
/**
 * Serialises every config writer (config apply and policy apply share it): first the in-process chain, so this process
 * never contends with itself, then the `config.lock` file, so a CLI write and a dashboard write can't interleave.
 */
export function withConfigLock<T>(fn: () => Promise<T>): Promise<T> {
  const locked = () => withFileLock(configLockPath(), fn);
  const run = tail.then(locked, locked);
  tail = run.catch(() => undefined);
  return run;
}

async function assertNoConflicts(next: Config): Promise<void> {
  const { installs } = await loadManifest();
  const edited: string[] = [];
  const foreign: string[] = [];
  for (const rec of Object.values(installs)) {
    const target = { scope: rec.scope, agentsDir: rec.agentsDir, settingsPath: rec.settingsPath };
    const ops = await install(target, next, { dryRun: true, mainAgent: rec.mainAgent });
    // A settings key conflict (`<settings.json> (<key>)`) is only reported for a key we wrote, so it was edited by hand.
    const keyConflict = (path: string) => path.startsWith(`${rec.settingsPath} (`);
    for (const op of ops) if (op.op === "conflict") (rec.files[op.path] || keyConflict(op.path) ? edited : foreign).push(op.path);
  }
  if (foreign.length) throw new CliError(`${foreign.join(", ")} exists and isn't managed by claude-manager`, 1, "conflict");
  if (edited.length) {
    throw new CliError(
      `${edited.join(", ")} ${edited.length === 1 ? "was" : "were"} edited by hand; rerun with --force ("claude-manager install --force") to overwrite (a backup is kept).`,
      1,
      "conflict",
    );
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Puts the previous config.json bytes back atomically (tmp + rename), so the etag matches the old one again. */
async function restore(path: string, text: string | undefined): Promise<void> {
  if (text === undefined) return void (await rm(path, { force: true }));
  const tmp = `${path}.${process.pid}.restore.tmp`;
  try {
    await Bun.write(tmp, text);
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

/**
 * Restores config.json, then best-effort re-renders every install with the old config, then puts the previous policy
 * snapshot bytes back (they match the old agent files again); never loses the original error.
 */
async function rollback(err: unknown, path: string, before: string | undefined, previous: Config, snapshotBefore: string | undefined): Promise<Error> {
  const failures: string[] = [];
  try {
    await restore(path, before);
    await reapplyAll(previous).catch((e: unknown) => failures.push(`re-apply previous config: ${message(e)}`));
    await syncProjectAgents(previous, await loadManifest()).catch((e: unknown) => failures.push(`revert project agent settings: ${message(e)}`));
  } catch (e) {
    failures.push(`restore ${path}: ${message(e)}`); // config.json may still hold the new config: don't re-render the old one over it
  }
  const snapshot = policySnapshotPath();
  await restore(snapshot, snapshotBefore).catch((e: unknown) => failures.push(`restore ${snapshot}: ${message(e)}`));
  if (!failures.length && err instanceof CliError) return err;
  const suffix = failures.length ? `; rollback failed: ${failures.join("; ")}` : "";
  return new Error(`apply config: ${message(err)}${suffix}`, { cause: err });
}

/** Keeps the newest MAX_CONFIG_BACKUPS `*-config.json` backups (names start with an ISO stamp, so they sort by time). */
async function pruneConfigBackups(dir: string): Promise<void> {
  const old = (await readdir(dir)).filter((f) => f.endsWith(CONFIG_BACKUP_SUFFIX)).sort().slice(0, -MAX_CONFIG_BACKUPS);
  await Promise.all(old.map((f) => rm(join(dir, f), { force: true })));
}

/** Tells managers what changed (app events). Outside the rollback try: a failed append never undoes a saved config. */
async function announce(prev: Config, next: Config): Promise<void> {
  for (const e of configEvents(prev, next)) {
    try {
      await appendEvent(e.kind, e.project, e.detail);
    } catch (err) {
      console.warn(`config: saved, but the ${e.kind} event was not recorded: ${message(err)}`);
    }
  }
}

/**
 * Under the config lock: check the etag, load config + manifest, build the next config, dry-run (conflict = nothing written),
 * back up config.json, write it atomically, re-render every install, recompile the policy snapshot, roll back on I/O failure.
 */
export function applyConfig(build: ConfigBuild, opts: ApplyOptions = {}): Promise<ApplyResult> {
  const write = async (): Promise<ApplyResult> => {
    const path = configPath();
    const before = await readText(path);
    if (opts.expectedEtag !== undefined && configEtag(before) !== opts.expectedEtag) throw new StaleConfigError();
    const config = await loadConfig();
    // A legacy config gets Default's team stored before the change, so an agent this write adds joins no team by itself.
    // A no-op write still writes nothing: the snapshot alone is not a change.
    const snapped = withDefaultSnapshot(config);
    const next = await build(snapped, await loadManifest());
    if (opts.skipUnchanged && JSON.stringify(next) === JSON.stringify(snapped)) return { applied: 0, config, etag: configEtag(before) };
    await assertOwnerLoosens(config, next, opts.caller);
    await assertNoConflicts(next);
    // Only a default this apply changes may refuse; one the owner overrode earlier is left alone by the sync.
    const was = desiredProjectAgents(config);
    const changed = (await planProjectAgents(next, await loadManifest())).filter((c) => was.get(c.path) !== c.agent);
    if (!opts.forceAgentSetting) assertNoForeignAgents(changed);
    if (before !== undefined) {
      const backup = backupPath("config.json");
      await Bun.write(backup, before);
      await pruneConfigBackups(dirname(backup));
    }
    const snapshotBefore = await readText(policySnapshotPath());
    try {
      await writeJson(path, storedConfig(next));
      const applied = (await reapplyAll(next)).length;
      await syncProjectAgents(next, await loadManifest(), { force: new Set(opts.forceAgentSetting ? changed.map((c) => c.path) : []) });
      await refreshPolicySnapshot(next);
      await announce(config, next);
      return { applied, config: next, etag: configEtag(await readText(path)) };
    } catch (err) {
      throw await rollback(err, path, before, config, snapshotBefore);
    }
  };
  return withConfigLock(async () => {
    const result = await write();
    try {
      await opts.underLock?.();
    } catch (err) {
      console.warn(`config: saved, but the step after the save failed: ${message(err)}`);
    }
    return result;
  });
}

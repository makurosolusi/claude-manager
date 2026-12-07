import { dirname } from "node:path";
import { rm } from "node:fs/promises";
import { CliError } from "../cli.error.ts";
import { configPath, loadConfig, saveConfig } from "../config/config.store.ts";
import { revertProjectAgents } from "../divisions/divisions.agent.ts";
import { planRemoveSkill } from "../guide/guide.skill.ts";
import { clearSleep, migratePolicy } from "../policy/policy.service.ts";
import { sha256 } from "../storage/json.file.ts";
import { loadManifest, saveManifest } from "./install.manifest.ts";
import { planRemoveBundle } from "./install.bundles.ts";
import { planRemoveSlash } from "./install.slash.ts";
import { getKey, pruneEmptySections, revertKey } from "./settings.merge.ts";
import { hookPrunePaths, pruneEmpty, revertExtraHooks } from "./settings.hooks.ts";
import { writeSettingsAtomic } from "./settings.atomic.ts";
import { revertPolicySettings } from "./settings.lists.ts";
import { type FileOp, parseSettings, readText, type Target } from "./install.target.ts";

/**
 * The policy footprint is gone, so a set sleep (active or expired) ends too: `sleep` → `lastSleep`, how "off".
 * No lock here: the uninstall command holds the config lock around the whole write phase.
 */
async function endSleep(): Promise<void> {
  try {
    // A 2.x policy is migrated first: `clearSleep` refuses its old fields. The migration ends the sleep too.
    const stored = await loadConfig();
    const { config } = stored.policy?.sleep ? migratePolicy(stored, new Date()) : { config: stored };
    if (config !== stored) await saveConfig(config);
    if (config.policy?.sleep) await saveConfig(clearSleep(config, "off", new Date()));
  } catch (err) {
    throw new Error(`uninstall: end sleep mode in ${configPath()}: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * Reverts exactly what install wrote; files/keys the user changed since are left alone.
 * A policy in this scope's .claude dir is reverted first, so the install's compare-with-backup sees the original file.
 */
export async function uninstall(target: Target, opts: { dryRun?: boolean } = {}): Promise<FileOp[]> {
  const manifest = await loadManifest();
  const record = manifest.installs[target.settingsPath];
  if (!record) throw new CliError(`claude-manager is not installed in ${target.scope} scope (${target.settingsPath})`);
  const ops: FileOp[] = [];
  const writes: Array<() => Promise<unknown>> = [];
  let raw = await readText(target.settingsPath);

  const policy = manifest.policy;
  if (policy && dirname(policy.settingsPath) === dirname(target.settingsPath)) {
    const reverted = await revertPolicySettings(policy, opts);
    ops.push(...reverted.ops);
    if (opts.dryRun) {
      if (policy.settingsPath === target.settingsPath) raw = reverted.text;
    } else {
      await rm(policy.compiledPath, { force: true });
      delete manifest.policy;
      await saveManifest(manifest);
      await endSleep();
      raw = await readText(target.settingsPath);
    }
  }

  for (const [path, rec] of Object.entries(record.files)) {
    const onDisk = await readText(path);
    if (onDisk === undefined) continue;
    if (sha256(onDisk) !== rec.sha256) {
      ops.push({ path, op: "keep-modified" });
      continue;
    }
    ops.push({ path, op: rec.backup ? "restore" : "remove" });
    writes.push(async () => {
      if (rec.backup) await Bun.write(path, Bun.file(rec.backup));
      else await rm(path, { force: true });
    });
  }

  for (const owned of [record.skill && (await planRemoveSkill(record.skill)), record.slash && (await planRemoveSlash(record.slash))]) {
    if (!owned) continue;
    ops.push(owned.op);
    if (owned.write) writes.push(owned.write);
  }

  for (const [name, rec] of Object.entries(record.bundles ?? {})) {
    const bundle = await planRemoveBundle(name, rec);
    if (!bundle) continue;
    ops.push(bundle.op);
    if (bundle.write) writes.push(bundle.write);
  }

  if (raw !== undefined) {
    const settings = parseSettings(raw, target.settingsPath);
    const keys = Object.keys(record.settings.keys);
    for (const key of keys) revertKey(settings, key, record.settings.keys[key]!);
    const hooks = record.hooks ?? [];
    for (const h of revertExtraHooks(settings, hooks)) {
      if (h.result === "keep-modified") ops.push({ path: target.settingsPath, op: "keep-modified" });
    }
    const backupRaw = record.settings.backup ? await readText(record.settings.backup) : undefined;
    const backup = backupRaw === undefined ? undefined : parseSettings(backupRaw, record.settings.backup!);
    // Compare before and after pruning: a backup without `env` only matches once our emptied `env: {}` is gone,
    // while a backup that itself held an empty `env: {}` only matches before.
    const isBackup = () => backup !== undefined && Bun.deepEquals(backup, settings);
    if (!isBackup()) {
      pruneEmptySections(settings, keys);
      // A hooks path the backup itself holds (the user's own empty list) was not ours to create, so keep it.
      const hookPaths = hookPrunePaths(hooks.map((h) => h.event));
      pruneEmpty(settings, backup ? hookPaths.filter((p) => getKey(backup, p) === undefined) : hookPaths);
    }
    if (isBackup()) {
      ops.push({ path: target.settingsPath, op: "restore" });
      writes.push(() => writeSettingsAtomic(target.settingsPath, backupRaw!));
    } else {
      const remove = !record.settings.backup && Object.keys(settings).length === 0;
      ops.push({ path: target.settingsPath, op: remove ? "remove" : "update" });
      writes.push(() =>
        remove
          ? rm(target.settingsPath, { force: true })
          : writeSettingsAtomic(target.settingsPath, `${JSON.stringify(settings, null, 2)}\n`),
      );
    }
  }

  // The project defaults' `agent` settings go with the last install.
  const last = Object.keys(manifest.installs).length === 1;
  if (last) ops.push(...(await revertProjectAgents(manifest, { dryRun: true })));
  if (opts.dryRun) return ops;
  for (const write of writes) await write();
  if (last) await revertProjectAgents(manifest);
  delete manifest.installs[target.settingsPath];
  await saveManifest(manifest);
  return ops;
}

import { cp, lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { allRoles, ownValue, resolveRoles } from "../roles/roles.registry.ts";
import { renderRole } from "../roles/roles.render.ts";
import { removeRole } from "../roles/roles.service.ts";
import { adoptBundle, isBundleEdited } from "../install/install.bundles.ts";
import { bundleRecord, isEdited } from "./market.installed.ts";

/** Where the copy an owner decision replaced or removed is kept. */
export const backupsDir = () => join(appDir(), "backups", "agents");

/** Where an edited skill folder an owner decision replaced or removed is kept. */
export const skillBackupsDir = () => join(appDir(), "backups", "skills");

/**
 * When the skill folder of `name` was edited by hand: copies it to `backups/skills/<name>-<time>/` and hands it to the install
 * that follows (adoptBundle), which replaces or removes it only when its own step runs; nothing is deleted here.
 * Returns the backup path; undefined when there is nothing edited to save.
 */
export async function backupBundle(name: string, now: Date = new Date()): Promise<string | undefined> {
  const rec = await bundleRecord(name);
  if (!rec || !(await isBundleEdited(rec)) || !(await lstat(rec.dir).catch(() => undefined))) return undefined;
  const path = join(skillBackupsDir(), `${name}-${now.toISOString().replace(/[:.]/g, "-")}`);
  await mkdir(skillBackupsDir(), { recursive: true });
  await cp(rec.dir, path, { recursive: true });
  await adoptBundle(name);
  return path;
}

/** Writes the agent as Claude Code would load it to `backups/agents/<name>-<time>.md` and returns the path. */
export async function backupRole(config: Config, name: string, now: Date = new Date()): Promise<string> {
  const role = allRoles(config).find((r) => r.name === name);
  if (!role) throw new CliError(`agent "${name}" not found`, 1, "not_found");
  const { disabled: _disabled, ...plain } = role;
  const path = join(backupsDir(), `${name}-${now.toISOString().replace(/[:.]/g, "-")}.md`);
  await mkdir(backupsDir(), { recursive: true });
  await Bun.write(path, renderRole(plain, resolveRoles(config), { care: false }));
  return path;
}

/** The market-hired role `name`; anything else is refused (the plain fire command handles those). */
export function requireMarketRole(config: Config, name: string) {
  const role = ownValue(config.customRoles, name);
  if (!role && !allRoles(config).some((r) => r.name === name)) throw new CliError(`agent "${name}" not found`, 1, "not_found");
  if (role?.origin?.source !== "market") throw new CliError(`"${name}" was not hired from a market; use fire`);
  return role!; // the source check above proves it exists
}

/**
 * Config transform of a market fire. An unedited copy is removed; an edited one is refused unless `force`, which writes a
 * backup first (`done.backup`; an edited skill folder is saved too, `done.bundleBackup`). The agent file itself goes with the re-install the config apply runs.
 */
export function marketFireBuild(name: string, force: boolean): { build: ConfigBuild; done: { backup?: string; bundleBackup?: string } } {
  const done: { backup?: string; bundleBackup?: string } = {};
  const build: ConfigBuild = async (config, manifest) => {
    requireMarketRole(config, name);
    if (await isEdited(config, name)) {
      if (!force) throw new CliError(`"${name}" was edited after it was hired; firing it would lose your changes. Use --force to fire it anyway (a backup is written first)`, 1, "conflict");
      done.backup = await backupRole(config, name);
    }
    const next = removeRole(config, name, manifest);
    done.bundleBackup = await backupBundle(name);
    return next;
  };
  return { build, done };
}

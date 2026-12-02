import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { allRoles, ownValue, resolveRoles } from "../roles/roles.registry.ts";
import { renderRole } from "../roles/roles.render.ts";
import { removeRole } from "../roles/roles.service.ts";
import { isEdited } from "./market.installed.ts";

/** Where the copy an owner decision replaced or removed is kept. */
export const backupsDir = () => join(appDir(), "backups", "agents");

/** Writes the agent as Claude Code would load it to `backups/agents/<name>-<time>.md` and returns the path. */
export async function backupRole(config: Config, name: string, now: Date = new Date()): Promise<string> {
  const role = allRoles(config).find((r) => r.name === name);
  if (!role) throw new CliError(`agent "${name}" not found`, 1, "not_found");
  const { disabled: _disabled, ...plain } = role;
  const path = join(backupsDir(), `${name}-${now.toISOString().replace(/[:.]/g, "-")}.md`);
  await mkdir(backupsDir(), { recursive: true });
  await Bun.write(path, renderRole(plain, resolveRoles(config)));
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
 * backup first (`done.backup`). The agent file itself goes with the re-install the config apply runs.
 */
export function marketFireBuild(name: string, force: boolean): { build: ConfigBuild; done: { backup?: string } } {
  const done: { backup?: string } = {};
  const build: ConfigBuild = async (config, manifest) => {
    requireMarketRole(config, name);
    if (await isEdited(config, name)) {
      if (!force) throw new CliError(`"${name}" was edited after it was hired; firing it would lose your changes. Use --force to fire it anyway (a backup is written first)`, 1, "conflict");
      done.backup = await backupRole(config, name);
    }
    return removeRole(config, name, manifest);
  };
  return { build, done };
}

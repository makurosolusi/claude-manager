import type { ConfigBuild } from "../config/config.apply.ts";
import { type Config, loadConfigSync } from "../config/config.store.ts";
import { hiddenBuild, isHidden } from "./projects.hidden.ts";

/** The private project list (config `privateProjects`), read in sync; empty when none. */
export const privateList = (config: Config = loadConfigSync()): string[] => config.privateProjects ?? [];

/** True when `cwd` is private: in (or under an entry of) `privateProjects`, or hidden from the dashboard. The global brain skips these. */
export function isPrivate(cwd: string, config: Config = loadConfigSync()): boolean {
  return isHidden(cwd, [...privateList(config), ...(config.hiddenProjects ?? [])]);
}

/** Config transform for `projects private` / `projects public`: removes, then adds; same rules as `hiddenBuild`. */
export const privateBuild = (add: readonly string[] = [], remove: readonly string[] = []): ConfigBuild => hiddenBuild(add, remove, "privateProjects");

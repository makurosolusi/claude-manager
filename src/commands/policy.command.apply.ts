import { existsSync, statSync } from "node:fs";
import { home } from "../app.paths.ts";
import { dirname, join, parse, resolve } from "node:path";
import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { type Ask, callerOf, withOwnerYes } from "../control/control.caller.ts";
import { applyPolicy } from "../policy/policy.apply.ts";

const isDir = (dir: string) => existsSync(dir) && statSync(dir).isDirectory();

/**
 * Project root for sleep: the git root of `from`, else `from` itself. A path the owner named must exist (CliError otherwise).
 * With no path the working folder is tried, and home is used when that is gone or is `/`, which is no project to sleep in.
 */
export function sleepRoot(from?: string): string {
  if (from !== undefined && !isDir(resolve(from))) throw new CliError(`sleep: project ${from} does not exist or is not a folder`);
  const dir = resolve(from ?? (isDir(process.cwd()) ? process.cwd() : home()));
  let root = dir;
  try {
    root = gitRoot(dir);
  } catch {
    // Not in a repo is fine for sleep: the folder itself.
  }
  return root === parse(root).root ? home() : root;
}

/** Nearest ancestor of `from` holding `.git`. */
export function gitRoot(from = process.cwd()): string {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) throw new CliError(`${from} is not inside a git repository: project scope needs one`);
  }
}

/** CLI option for a source-run hook (development only); pass it as `devHook`. */
export const DEV_HOOK_OPTION = { "dev-hook": { type: "boolean", default: false } } as const;

/** Writes one change through the shared `applyPolicy` path (same as the dashboard API) and says so. */
export async function runPolicyChange(build: ConfigBuild, done: string, deps: { env?: NodeJS.ProcessEnv; ask?: Ask } = {}): Promise<number> {
  const caller = callerOf(deps.env);
  await withOwnerYes(caller, deps.ask, () => applyPolicy(build, { caller }));
  console.log(done);
  return 0;
}

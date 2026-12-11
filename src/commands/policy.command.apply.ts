import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { type Ask, callerOf, withOwnerYes } from "../control/control.caller.ts";
import { applyPolicy } from "../policy/policy.apply.ts";

/** Project root for sleep: the git root when there is one, else `from` (default cwd), else the home directory. */
export function sleepRoot(from = process.cwd()): string {
  try {
    return gitRoot(from);
  } catch {
    // Not in a repo is fine for sleep: fall back to the folder itself, or home when it is unusable.
    const dir = resolve(from);
    return existsSync(dir) && statSync(dir).isDirectory() ? dir : homedir();
  }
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

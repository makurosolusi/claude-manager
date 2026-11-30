import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { HOST_SESSION_ENV, readOwned } from "../host/host.owned.ts";

// Hooks inherit Claude Code's environment, and a cloned repo's `.claude/settings.json` `env` block is part of it (at once
// with `-p`, after the trust dialog otherwise; code.claude.com/docs/en/settings-reference, read 2026-11-30). So an
// installed hook takes its state dir from where its own binary lives, not from a variable. Hook fast path: node:fs only.

type Env = Record<string, string | undefined>;
/** Set when `CLAUDE_CONFIG_DIR` is not a directory `install` recorded; `extraPaths` are then off. */
export const CONFIG_UNTRUSTED_ENV = "CLAUDE_MANAGER_CONFIG_UNTRUSTED";
const DEFAULT_APP_NAME = ".claude-manager";

/** What `install` and `update` record next to the live binary; every field is missing in a 2.2.0 `live.json`. */
export interface InstallPaths { app?: string; home?: string; configDirs?: string[] }

const real = (p: string): string | null => {
  try {
    return realpathSync.native(p);
  } catch {
    return null; // missing or unreadable: never equal to a known directory
  }
};
const abs = (v: unknown): v is string => typeof v === "string" && isAbsolute(v);
const same = (a: string, b: string) => a === b || (real(a) !== null && real(a) === real(b));

/** The state dir `execPath` is the live binary of (`<dir>/bin/claude-manager` beside `live.json`), with its record; else null. */
export function liveHome(execPath: string): { dir: string; paths: InstallPaths } | null {
  const bin = dirname(execPath);
  if (basename(execPath) !== "claude-manager" || basename(bin) !== "bin") return null;
  let text: string;
  try {
    text = readFileSync(join(bin, "live.json"), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null; // some other bin dir, e.g. ~/.local/bin
    return { dir: dirname(bin), paths: {} };
  }
  try {
    return { dir: dirname(bin), paths: (JSON.parse(text) as InstallPaths | null) ?? {} };
  } catch {
    return { dir: dirname(bin), paths: {} }; // a torn record: the binary's place still says which home it is
  }
}

/** HOME for a live binary: the recorded one, else (2.2.0) the parent of a default-named state dir; null when unknown. */
function installHome(dir: string, paths: InstallPaths): string | null {
  if (abs(paths.home)) return paths.home;
  return basename(dir) === DEFAULT_APP_NAME ? dirname(dir) : null;
}

/** Rewrites `env` in place so nothing below it can read a state dir, HOME or host session that a repo supplied. */
export function pinHookEnv(env: Env, execPath: string): void {
  const live = liveHome(execPath);
  const paths = live?.paths ?? {};
  const home = live ? installHome(live.dir, paths) : null;
  if (home) env.HOME = home;
  delete env.CLAUDE_MANAGER_HOME;
  // A default install keeps the variable unset: the shell checks then also know its `~/.claude-manager` spellings.
  if (live && !(env.HOME && same(join(env.HOME, DEFAULT_APP_NAME), live.dir))) {
    env.CLAUDE_MANAGER_HOME = abs(paths.app) && same(paths.app, live.dir) ? paths.app : live.dir;
  }
  const app = env.CLAUDE_MANAGER_HOME ?? (env.HOME ? join(env.HOME, DEFAULT_APP_NAME) : null);

  delete env[CONFIG_UNTRUSTED_ENV];
  const cfg = env.CLAUDE_CONFIG_DIR;
  const known = [...(env.HOME ? [join(env.HOME, ".claude")] : []), ...(Array.isArray(paths.configDirs) ? paths.configDirs.filter(abs) : [])];
  if (cfg && !(abs(cfg) && known.some((d) => same(d, cfg)))) env[CONFIG_UNTRUSTED_ENV] = "1";

  const host = env[HOST_SESSION_ENV];
  if (!host || !app) return;
  try {
    if (!Object.hasOwn(readOwned(join(app, "host", "owned.json")), host)) delete env[HOST_SESSION_ENV];
  } catch (err) {
    process.stderr.write(`claude-manager hook: host session not checked (${(err as Error).name})\n`);
  }
}

/** True inside a compiled binary, whatever it is called and whatever the environment says. */
const compiled = () => /^\/\$bunfs\/|~BUN/i.test(import.meta.dir);

/** The hook entry's call. A run from source keeps its environment (dev and tests): its command names the checkout. */
export function pinInstalledHook(): void {
  if (compiled()) pinHookEnv(process.env, process.execPath);
}

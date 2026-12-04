import { accessSync, constants, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { home } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { loadConfigSync } from "../config/config.store.ts";

// Where the `claude` binary is, for every caller (host spawns, connection test, sign-in, plugins, doctor, update, setup
// status). A service or app started from the GUI gets a minimal PATH (/usr/bin:/bin:...), so PATH alone misses the
// official installer's ~/.local/bin. Resolved live with a short cache: a Claude installed later is found without a restart.

/** The bare name callers pass to mean "resolve it here". */
export const DEFAULT_CLAUDE_BIN = "claude";
/** Overrides PATH and the known places (a path or a name looked up on PATH); the custom path in config.json wins over it. */
export const CLAUDE_BIN_ENV = "CLAUDE_MANAGER_CLAUDE_BIN";
/** A resolution is reused this long, so a burst of spawns does not stat the disk each time. */
export const CLAUDE_BIN_CACHE_MS = 5000;

export type ClaudeSource = "config" | "env" | "path" | "known";
/** `path` is what to spawn; `found` is false when nothing executable is there (spawning it then fails with ENOENT). */
export interface ClaudeBin { path: string; source: ClaudeSource | null; found: boolean }

/** Folders Claude Code installers use, whether or not they exist yet: the official installer, the older local one, Homebrew, npm. */
export function claudeKnownDirs(env: NodeJS.ProcessEnv = process.env, h: string = home()): string[] {
  const npm = env.npm_config_prefix ? [join(env.npm_config_prefix, "bin")] : [];
  return [...new Set([join(h, ".local", "bin"), join(h, ".claude", "local"), "/opt/homebrew/bin", "/usr/local/bin", ...npm])];
}

/** True for a regular file this process may execute. */
export function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false; // missing, unreadable or not executable all mean "not usable"
  }
}

const onPath = (name: string, pathEnv: string): string | null => {
  for (const dir of pathEnv.split(delimiter)) if (dir && isExecutable(join(dir, name))) return join(dir, name);
  return null;
};

/** One uncached resolution. Order: config `claudePath`, CLAUDE_MANAGER_CLAUDE_BIN, PATH, then the known install folders. */
export function findClaudeBin(o: { claudePath?: string | null; env?: NodeJS.ProcessEnv; home?: string } = {}): ClaudeBin {
  const env = o.env ?? process.env;
  // An explicit choice is final: a broken one is reported as not found, never silently swapped for another install.
  if (o.claudePath) return { path: o.claudePath, source: "config", found: isExecutable(o.claudePath) };
  const given = env[CLAUDE_BIN_ENV];
  if (given) {
    const path = given.includes("/") ? given : onPath(given, env.PATH ?? "") ?? given;
    return { path, source: "env", found: isExecutable(path) };
  }
  const fromPath = onPath(DEFAULT_CLAUDE_BIN, env.PATH ?? "");
  if (fromPath) return { path: fromPath, source: "path", found: true };
  const known = claudeKnownDirs(env, o.home ?? home()).map((d) => join(d, DEFAULT_CLAUDE_BIN)).find(isExecutable);
  return known ? { path: known, source: "known", found: true } : { path: DEFAULT_CLAUDE_BIN, source: null, found: false };
}

/** config.json's `claudePath`; a malformed file must not stop Claude Code from being found, so it reads as "not set". */
function savedClaudePath(): string | null {
  try {
    return loadConfigSync().claudePath ?? null;
  } catch (err) {
    console.error(`claude-manager: finding Claude Code without the custom claudePath, config.json is unreadable: ${(err as Error).message}`);
    return null;
  }
}

let cached: { at: number; key: string; bin: ClaudeBin } | null = null;

/**
 * The live resolution. config.json is read each time (a saved custom path applies at once); a binary found with the
 * same inputs is reused for CLAUDE_BIN_CACHE_MS. `fresh` skips the cache ("Find again", setup status).
 */
export function resolveClaudeBin(fresh = false): ClaudeBin {
  const claudePath = savedClaudePath();
  const key = [claudePath, process.env[CLAUDE_BIN_ENV], process.env.PATH, home()].join("\0");
  const now = Date.now();
  // Only a found binary is reused: a miss is looked up again, so an install made a second ago is used at once.
  if (!fresh && cached?.bin.found && cached.key === key && now - cached.at < CLAUDE_BIN_CACHE_MS) return cached.bin;
  const bin = findClaudeBin({ claudePath });
  cached = { at: now, key, bin };
  return bin;
}

/** `bin` as given, except the bare default name, which becomes the resolved absolute path. */
export const claudeCmd = (bin: string): string => (bin === DEFAULT_CLAUDE_BIN ? resolveClaudeBin().path : bin);
/** An argv prefix (`["claude"]`, or a test's `["bun", fake]`) with the default name resolved. */
export const claudeArgv = (bin: string[]): string[] => (bin.length === 1 ? [claudeCmd(bin[0]!)] : bin);

/**
 * `env` with the binary's folder on PATH, so the tools Claude Code starts itself find their siblings. A known install
 * folder goes first; any other folder (a custom path) goes last, so its other programs never shadow the owner's.
 */
export function withClaudeDir<T extends Record<string, string | undefined>>(cmd0: string, env: T): T {
  if (!isAbsolute(cmd0)) return env;
  const dir = dirname(cmd0);
  const parts = (env.PATH ?? "").split(delimiter).filter(Boolean);
  if (parts.includes(dir)) return env;
  return { ...env, PATH: (claudeKnownDirs().includes(dir) ? [dir, ...parts] : [...parts, dir]).join(delimiter) };
}

/** Output of a real Claude Code `--version`, e.g. "2.1.336 (Claude Code)". */
const CLAUDE_VERSION_RE = /^(\d+\.\d+\.\d+)\s+\(Claude Code\)/m;
const CHECK_TIMEOUT_MS = 10_000;

/**
 * Proves `path` is Claude Code: absolute, executable, and `<path> --version` names Claude Code. Returns the version;
 * a failed check throws a CliError ("invalid") that says which; a spawn failure throws an Error with its cause.
 */
export async function checkClaudeBin(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new CliError(`${path}: give the full path, starting with /`);
  if (!isExecutable(path)) throw new CliError(`${path}: no program there (missing, a folder, or not executable)`);
  let out: string;
  try {
    const proc = Bun.spawn([path, "--version"], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: CHECK_TIMEOUT_MS });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    out = code === 0 ? stdout : "";
  } catch (err) {
    throw new Error(`${path} --version: ${(err as Error).message}`, { cause: err });
  }
  const v = CLAUDE_VERSION_RE.exec(out)?.[1];
  if (!v) throw new CliError(`${path} is not Claude Code: \`--version\` did not print "<version> (Claude Code)"`);
  return v;
}

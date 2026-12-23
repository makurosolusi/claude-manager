import { hidden } from "../machine/process.group.ts";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, posix, win32 } from "node:path";
import { home } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { readNewest } from "./claude.newest.ts";

// Where the `claude` binary is, for every caller (host spawns, connection test, sign-in, plugins, doctor, update, setup
// status). A service or app started from the GUI gets a minimal PATH (/usr/bin:/bin:...), so PATH alone misses the
// official installer's ~/.local/bin. Resolved live with a short cache: a Claude installed later is found without a restart.

/** The bare name callers pass to mean "resolve it here". */
export const DEFAULT_CLAUDE_BIN = "claude";
/** Overrides PATH and the known places (a path or a name looked up on PATH); the custom path in config.json wins over it. */
export const CLAUDE_BIN_ENV = "CLAUDE_MANAGER_CLAUDE_BIN";
/** A resolution is reused this long, so a burst of spawns does not stat the disk each time. */
export const CLAUDE_BIN_CACHE_MS = 5000;

export type ClaudeSource = "config" | "env" | "newest" | "path" | "known";
/**
 * `path` is what to spawn; `found` is false when nothing executable is there (spawning it then fails with ENOENT).
 * `hint` says how to fix a miss caused by an npm `.cmd` launcher on Windows.
 */
export interface ClaudeBin { path: string; source: ClaudeSource | null; found: boolean; hint?: string }

const pathApi = (platform: string) => (platform === "win32" ? win32 : posix);

/**
 * Folders Claude Code installers use, whether or not they exist yet. Unix: the official installer, the older local one,
 * Homebrew, npm. Windows: the native installer (%USERPROFILE%\.local\bin), WinGet's links, npm's global folder.
 */
export function claudeKnownDirs(env: NodeJS.ProcessEnv = process.env, h: string = home(), platform: string = process.platform): string[] {
  if (platform === "win32") {
    const p = win32.join;
    const dirs = [p(h, ".local", "bin"), env.LOCALAPPDATA && p(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"), env.APPDATA && p(env.APPDATA, "npm"), env.npm_config_prefix];
    return [...new Set(dirs.filter((d): d is string => !!d))];
  }
  const npm = env.npm_config_prefix ? [join(env.npm_config_prefix, "bin")] : [];
  return [...new Set([join(h, ".local", "bin"), join(h, ".claude", "local"), "/opt/homebrew/bin", "/usr/local/bin", ...npm])];
}

/** File names `claude` may have: the bare name on Unix; on Windows one per PATHEXT extension, in PATHEXT order. */
export function claudeNames(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform !== "win32") return [DEFAULT_CLAUDE_BIN];
  const exts = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").map((e) => e.trim().toLowerCase()).filter((e) => e.startsWith("."));
  return [...new Set(exts)].map((e) => DEFAULT_CLAUDE_BIN + e);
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

/** A Windows batch launcher (npm's `claude.cmd`): it can't be spawned without a shell. */
export const isBatchShim = (path: string): boolean => /\.(cmd|bat)$/i.test(path);
/** Why a batch launcher is refused, and the fix. */
export const shimHint = (path: string): string =>
  `${path} is a .cmd launcher, which claude-manager can't start without a shell. Install Claude Code with the native installer (irm https://claude.ai/install.ps1 | iex), or set the path of its claude.exe`;

/** The native binary an npm `claude.cmd` launches: a sibling claude.exe, or the npm package's bin\claude.exe. */
export function nativeForShim(shim: string, exists: (p: string) => boolean = isExecutable): string | null {
  const dir = win32.dirname(shim);
  return [win32.join(dir, "claude.exe"), win32.join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe")].find(exists) ?? null;
}

interface Probe { platform: string; env: NodeJS.ProcessEnv; exists: (p: string) => boolean; shims: string[] }

/** PATH's folders; on Windows a folder may be written in quotes ("C:\\Program Files\\x"), which are not part of it. */
const pathDirs = (q: Probe): string[] =>
  (q.env.PATH ?? "").split(pathApi(q.platform).delimiter).map((d) => (q.platform === "win32" ? d.trim().replace(/^"(.*)"$/, "$1") : d));

/** The names to try for `base`: as given, or on Windows with each PATHEXT extension when it has none. */
const namesFor = (base: string, q: Probe): string[] =>
  (q.platform === "win32" && !win32.extname(base) ? claudeNames(q.platform, q.env).map((n) => base + n.slice(DEFAULT_CLAUDE_BIN.length)) : [base]);

/** The first usable `claude` in `dirs`; a batch launcher is swapped for its native binary, or skipped and remembered. */
function firstIn(dirs: string[], q: Probe, base: string = DEFAULT_CLAUDE_BIN): string | null {
  const P = pathApi(q.platform);
  for (const dir of dirs) {
    if (!dir) continue;
    for (const name of namesFor(base, q)) {
      const cand = P.join(dir, name);
      if (!q.exists(cand)) continue;
      if (q.platform !== "win32" || !isBatchShim(cand)) return cand;
      const native = nativeForShim(cand, q.exists);
      if (native) return native;
      q.shims.push(cand);
    }
  }
  return null;
}

/**
 * One uncached resolution. Order: config `claudePath`, CLAUDE_MANAGER_CLAUDE_BIN, the picked `newest` while it is there,
 * PATH, then the known install folders.
 */
export function findClaudeBin(o: { claudePath?: string | null; newest?: string | null; env?: NodeJS.ProcessEnv; home?: string; platform?: string; exists?: (p: string) => boolean } = {}): ClaudeBin {
  const q: Probe = { platform: o.platform ?? process.platform, env: o.env ?? process.env, exists: o.exists ?? isExecutable, shims: [] };
  const win = q.platform === "win32";
  // An explicit choice is final: a broken one is reported as not found, never silently swapped for another install.
  const explicit = (path: string, source: ClaudeSource): ClaudeBin =>
    win && isBatchShim(path) ? { path, source, found: false, hint: shimHint(path) } : { path, source, found: q.exists(path) };
  if (o.claudePath) return explicit(o.claudePath, "config");
  const given = q.env[CLAUDE_BIN_ENV];
  if (given) {
    const isPath = win ? /[\\/]/.test(given) : given.includes("/");
    if (isPath) return explicit(given, "env");
    const named = firstIn(pathDirs(q), q, given);
    return named ? { path: named, source: "env", found: true } : { path: given, source: "env", found: false, ...(q.shims[0] ? { hint: shimHint(q.shims[0]) } : {}) };
  }
  if (o.newest && q.exists(o.newest)) return { path: o.newest, source: "newest", found: true };
  const fromPath = firstIn(pathDirs(q), q);
  if (fromPath) return { path: fromPath, source: "path", found: true };
  const known = firstIn(claudeKnownDirs(q.env, o.home ?? home(), q.platform), q);
  if (known) return { path: known, source: "known", found: true };
  return { path: DEFAULT_CLAUDE_BIN, source: null, found: false, ...(q.shims[0] ? { hint: shimHint(q.shims[0]) } : {}) };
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
  const choice = readNewest();
  const newest = choice && "path" in choice ? choice.path : null;
  const key = [claudePath, newest, process.env[CLAUDE_BIN_ENV], process.env.PATH, home()].join("\0");
  const now = Date.now();
  // Only a found binary is reused: a miss is looked up again, so an install made a second ago is used at once.
  if (!fresh && cached?.bin.found && cached.key === key && now - cached.at < CLAUDE_BIN_CACHE_MS) return cached.bin;
  const bin = findClaudeBin({ claudePath, newest });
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
  if (!isAbsolute(path)) throw new CliError(`${path}: give the full path (an absolute path)`);
  if (process.platform === "win32" && isBatchShim(path)) throw new CliError(shimHint(path));
  if (!isExecutable(path)) throw new CliError(`${path}: no program there (missing, a folder, or not executable)`);
  let out: string;
  try {
    const proc = Bun.spawn([path, "--version"], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: CHECK_TIMEOUT_MS, ...hidden() });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    out = code === 0 ? stdout : "";
  } catch (err) {
    throw new Error(`${path} --version: ${(err as Error).message}`, { cause: err });
  }
  const v = CLAUDE_VERSION_RE.exec(out)?.[1];
  if (!v) throw new CliError(`${path} is not Claude Code: \`--version\` did not print "<version> (Claude Code)"`);
  return v;
}

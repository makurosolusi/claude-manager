import { posix, win32 } from "node:path";
import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import type { Config } from "../config/config.store.ts";
import type { HiddenProjectsResponse } from "../server/dashboard.types.ts";

/** Most hidden-project entries config.json may hold. */
export const MAX_HIDDEN_PROJECTS = 500;
/** Longest accepted path, in characters (PATH_MAX). */
export const MAX_HIDDEN_PATH_CHARS = 4096;

/** A Windows absolute path: a drive (`C:\\…`) or a UNC share (`\\\\server\\share\\…`); never drive-relative `C:x`. */
const WIN_ABSOLUTE = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i;

/**
 * Lexically normalizes an absolute path (resolves `.`/`..`, drops the trailing separator; no realpath); 400-style
 * CliError when it is unusable. Windows also takes a drive or UNC path, normalized with `\\`; a drive root is refused like "/".
 */
export function normalizeHiddenPath(raw: unknown, platform: string = process.platform): string {
  if (typeof raw !== "string") throw new CliError("project path must be a string");
  const label = JSON.stringify(raw.length > 80 ? `${raw.slice(0, 80)}…` : raw);
  if (raw.includes("\0")) throw new CliError(`invalid project path ${label}: contains a NUL character`);
  if (raw.length > MAX_HIDDEN_PATH_CHARS) throw new CliError(`invalid project path ${label}: longer than ${MAX_HIDDEN_PATH_CHARS} characters`);
  if (platform === "win32" && WIN_ABSOLUTE.test(raw)) {
    const out = win32.normalize(raw).replace(/\\+$/, "");
    if (/^[a-z]:$/i.test(out)) throw new CliError(`invalid project path ${label}: a drive root would hide every project on it`);
    return out;
  }
  if (!raw.startsWith("/")) throw new CliError(`invalid project path ${label}: must be absolute`);
  const out = posix.normalize(raw).replace(/\/+$/, "");
  if (out === "") throw new CliError(`invalid project path ${label}: "/" would hide every project`);
  return out;
}

/** Body of GET and PUT /api/projects/hidden: `invalid` lists config.json entries that were ignored (empty when the list is clean). */
export interface HiddenListResponse extends HiddenProjectsResponse { invalid: string[] }

/** Normalized path, or null when `raw` is not a usable absolute path (non-string, relative, NUL, "/", too long). */
export function tryNormalizeHidden(raw: unknown): string | null {
  try {
    return normalizeHiddenPath(raw);
  } catch (err) {
    if (err instanceof CliError) return null;
    throw err;
  }
}

const entryLabel = (v: unknown): string => {
  const s = typeof v === "string" ? v : (JSON.stringify(v) ?? String(v));
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
};

/** Cleans a hand-edited `hiddenProjects` value: sorted unique normalized paths, plus a label per dropped entry (a non-array value is one dropped entry). */
export function sanitizeHidden(raw: unknown): { hidden: string[]; invalid: string[] } {
  if (raw === undefined) return { hidden: [], invalid: [] };
  if (!Array.isArray(raw)) return { hidden: [], invalid: [entryLabel(raw)] };
  const hidden = new Set<string>();
  const invalid: string[] = [];
  for (const entry of raw) {
    const path = tryNormalizeHidden(entry);
    if (path === null) invalid.push(entryLabel(entry)); else hidden.add(path);
  }
  return { hidden: [...hidden].sort(), invalid };
}

/** Entries of the raw config.json text that `sanitizeHidden` drops. */
export const invalidHidden = (text: string | undefined): string[] =>
  text ? sanitizeHidden((JSON.parse(text) as { hiddenProjects?: unknown }).hiddenProjects).invalid : [];

/** True when `cwd` is a hidden entry or lies under one (entry + "/" prefix, so `/a/bc` is not under `/a/b`). */
export const isHidden = (cwd: string, hidden: readonly string[], platform: string = process.platform): boolean =>
  hidden.some((h) => cwd === h || cwd.startsWith(`${h}/`) || (platform === "win32" && cwd.startsWith(`${h}\\`))); // Windows folders nest with `\`

/** Config keys that hold a list of project paths: hidden from the dashboard, or private to the brain. */
export type PathListKey = "hiddenProjects" | "privateProjects";

const sortedUnique = (list: Iterable<string>): string[] => [...new Set(list)].sort();

/** Validates a stored list: array of normalized paths within the cap; throws CliError naming the bad entry. */
export function assertHiddenList(list: unknown, key: PathListKey = "hiddenProjects"): asserts list is string[] {
  if (!Array.isArray(list)) throw new CliError(`${key} must be an array of paths`);
  if (list.length > MAX_HIDDEN_PROJECTS) throw new CliError(`${key} holds ${list.length} entries; the limit is ${MAX_HIDDEN_PROJECTS}`);
  list.forEach((entry, i) => {
    if (normalizeHiddenPath(entry) !== entry) throw new CliError(`${key}[${i}] ${JSON.stringify(entry)} is not a normalized absolute path`);
  });
}

/** Sorted, deduplicated list with `paths` added; throws past MAX_HIDDEN_PROJECTS. */
export function addHidden(list: readonly string[], paths: readonly string[]): string[] {
  const next = sortedUnique([...list, ...paths.map((p) => normalizeHiddenPath(p))]);
  if (next.length > MAX_HIDDEN_PROJECTS) throw new CliError(`cannot hide more than ${MAX_HIDDEN_PROJECTS} projects`);
  return next;
}

/** Sorted list without the exact entries in `paths` (a path under a hidden ancestor stays hidden). */
export function removeHidden(list: readonly string[], paths: readonly string[]): string[] {
  const gone = new Set(paths.map((p) => normalizeHiddenPath(p)));
  return sortedUnique(list.filter((h) => !gone.has(h)));
}

/** Config transform shared by the CLI and PUT /api/projects/hidden: removes, then adds; empty list omits the key; unchanged returns the same object. `key` picks the list: hidden by default, private via projects.private.ts. */
export function hiddenBuild(add: readonly string[] = [], remove: readonly string[] = [], key: PathListKey = "hiddenProjects"): ConfigBuild {
  return (config: Config) => {
    const current = config[key] ?? [];
    assertHiddenList(current, key);
    const next = addHidden(removeHidden(current, remove), add);
    if (next.length === current.length && next.every((h, i) => h === current[i])) return config;
    const { [key]: _old, ...rest } = config;
    return next.length ? { ...rest, [key]: next } : rest;
  };
}

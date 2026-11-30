import { homedir, userInfo } from "node:os";
import { displayPath } from "../claude/path.display.ts";

// Privacy mode (screenshots, screen sharing): one flag per dashboard process. Every server module that holds machine
// details asks `isPrivacy()` before it reads or sends them, so the API never carries the data (CSS hiding would still ship it).

let on = false;

/** True while privacy mode is on. */
export const isPrivacy = (): boolean => on;

/** Turns privacy mode on or off for this dashboard process. */
export function setPrivacy(value: boolean): void {
  if (value && !on) outside.clear();
  on = value;
}

const W = "\\p{L}\\p{M}\\p{N}_"; // `\w` for any script
const ABS_PATH = new RegExp(`(?<![${W}.~:/-])/(?:[${W}.@+-]+/)+[${W}.@+-]*`, "gu");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** `text` with the home dir, however it is spelled (spaces kept or shell-escaped, NFC or NFD), replaced by `shown`. */
function maskHome(text: string, home: string, shown: string): string {
  if (!home || home === "/") return text;
  const spellings = [home, home.normalize("NFC"), home.normalize("NFD")].flatMap((h) => [h, h.replaceAll(" ", "\\ ")]);
  return [...new Set(spellings)].reduce((t, h) => t.replace(new RegExp(`(?<![${W}.~-])${escape(h)}(?![${W}.-])`, "gu"), shown), text);
}

/** `text` with every absolute path shortened to its `~` form under HOME, or `[path]` outside it; unchanged outside privacy mode. */
export function maskPaths(text: string): string {
  if (!on) return text;
  // The home dirs go first, as exact text: one with a space in it can't be told apart by a pattern. `userInfo` is the
  // account's real home when HOME is overridden (a demo home).
  const homes: [string, string][] = [[process.env.HOME || homedir(), "~"], [userInfo().homedir, "[home]"]];
  return homes.reduce((t, [h, shown]) => maskHome(t, h, shown), text).replace(/\[home\][^\s"'`)]*/g, "[path]").replace(ABS_PATH, (p) => {
    const shown = displayPath(p);
    return shown.startsWith("~") ? shown : "[path]";
  });
}

/** One path as the page may show it in privacy mode: `~/...` under HOME, else `[path]`; unchanged outside privacy mode. */
export function privatePath(path: string): string {
  if (!on) return path;
  const shown = displayPath(path);
  return shown.startsWith("~") ? shown : "[path]";
}

// Paths the page sends back (filters, a manager's folder) outside HOME: each gets its own name, so two never merge and
// the name leads back to the path. ponytail: kept for the life of the process, one entry per project seen.
const outside = new Map<string, string>();

/** `privatePath` for a path that identifies something: two paths outside HOME get different names ("[path]", "[path 2]"). */
export function privateId(path: string): string {
  const shown = privatePath(path);
  if (shown !== "[path]") return shown;
  for (const [id, p] of outside) if (p === path) return id;
  const id = outside.size ? `[path ${outside.size + 1}]` : "[path]";
  outside.set(id, path);
  return id;
}

/** The path a `privateId` stands for; anything else is returned as is. */
export function pathOfId(id: string): string {
  if (id === "~" || id.startsWith("~/")) return `${process.env.HOME || homedir()}${id.slice(1)}`;
  return outside.get(id) ?? id;
}

/** A manager record as the page may see it. */
export const privateRecord = <T extends { cwd: string; transcriptPath: string | null }>(m: T): T =>
  ({ ...m, cwd: privateId(m.cwd), transcriptPath: m.transcriptPath && privatePath(m.transcriptPath) });

/** A session row as the page may see it: no absolute path in the title or the project. */
export const privateSession = <T extends { title: string | null; project_cwd: string | null }>(s: T): T =>
  ({ ...s, title: maskTitle(s.title), project_cwd: s.project_cwd && privateId(s.project_cwd) });

/** `maskPaths` after hiding `paths` whole, so one with spaces in it is not left half visible. */
export const maskKnown = (text: string, paths: readonly string[]): string =>
  maskPaths(on ? paths.filter(Boolean).reduce((t, p) => t.replaceAll(p, privatePath(p)), text) : text);

/** `value` with `maskPaths` applied to every string inside it (copied, never mutated). */
export function maskDeep(value: unknown): unknown {
  if (typeof value === "string") return maskPaths(value);
  if (Array.isArray(value)) return value.map(maskDeep);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskDeep(v)]));
  return value;
}

/** `maskPaths` for a nullable title. */
export const maskTitle = (title: string | null): string | null => (title === null ? null : maskPaths(title));

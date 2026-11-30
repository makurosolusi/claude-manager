import { homedir, userInfo } from "node:os";
import { displayPath } from "../claude/path.display.ts";

// Privacy mode (screenshots, screen sharing): one flag per dashboard process. Every server module that holds machine
// details asks `isPrivacy()` before it reads or sends them, so the API never carries the data (CSS hiding would still ship it).

let on = false;

/** True while privacy mode is on. */
export const isPrivacy = (): boolean => on;

/** Turns privacy mode on or off for this dashboard process. */
export function setPrivacy(value: boolean): void {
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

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

const ABS_PATH = /(?<![\w.~:/-])\/(?:[\w.@+-]+\/)+[\w.@+-]*/g;

/** `text` with every absolute path shortened to its `~` form under HOME, or `[path]` outside it; unchanged outside privacy mode. */
export function maskPaths(text: string): string {
  if (!on) return text;
  return text.replace(ABS_PATH, (p) => {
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

/** `maskPaths` for a nullable title. */
export const maskTitle = (title: string | null): string | null => (title === null ? null : maskPaths(title));

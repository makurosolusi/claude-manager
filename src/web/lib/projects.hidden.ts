import type { HiddenListResponse } from "../../projects/projects.hidden.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import { displayOf } from "./projects.tree.ts";
import { words } from "../../lang/lang.ts";

/** Body of GET and PUT /api/projects/hidden. */
export type HiddenList = HiddenListResponse;
/** A change to the hidden list. */
export interface HiddenPatch { add?: string[]; remove?: string[] }

export const HIDDEN_PATH = "/api/projects/hidden";

/** Applies `patch` to the hidden list (PUT, guarded by `If-Match: etag`). */
export const saveHidden = (patch: HiddenPatch, etag: string): Promise<HiddenList> => sendJson<HiddenList>("PUT", HIDDEN_PATH, patch, etag);

/** True when `entry` hides `path` (the path itself or anything below it). */
export const covers = (entry: string, path: string): boolean => entry === "/" || path === entry || path.startsWith(`${entry}/`);

/** Drops duplicates and every path already covered by another one in the list (hiding a folder hides its children). */
export function compressPaths(paths: readonly string[]): string[] {
  const uniq = [...new Set(paths)].sort();
  return uniq.filter((p) => !uniq.some((q) => q !== p && covers(q, p)));
}

/** Hidden entries that hide `path`. */
export const coveringEntries = (path: string, entries: readonly string[]): string[] => entries.filter((e) => covers(e, path));

/** The nearest ancestor entry hiding `path` ("Hidden via …"), or null when only its own entry hides it. */
export function hiddenVia(path: string, entries: readonly string[]): string | null {
  const up = coveringEntries(path, entries).filter((e) => e !== path);
  return up.length ? up.reduce((a, b) => (b.length > a.length ? b : a)) : null;
}

const SAY = words(
  {
    via: (at: string) => `Hidden via ${at}`,
    andMore: (list: string, n: number) => `${list} and ${n} more`,
    hid: (n: number) => `Hid ${n} project${n === 1 ? "" : "s"}.`,
    unhid: (n: number) => `Unhid ${n} project${n === 1 ? "" : "s"}.`,
    changed: "The hidden list changed since this page loaded. Reload to see the current list, then try again.",
  },
  {
    via: (at) => `Tersembunyi lewat ${at}`,
    andMore: (list, n) => `${list} dan ${n} lainnya`,
    hid: (n) => `${n} proyek disembunyikan.`,
    unhid: (n) => `${n} proyek ditampilkan lagi.`,
    changed: "List tersembunyi berubah sejak halaman ini dimuat. Muat ulang untuk melihat list terbaru, lalu coba lagi.",
  },
);
/** "Hidden via ~/Documents/old" label of an ancestor entry. */
export const viaLabel = (entry: string, home: string | null): string => SAY().via(displayOf(entry, home));

/** Entries to remove so every one of `paths` shows again. */
export const unhideEntries = (paths: readonly string[], entries: readonly string[]): string[] =>
  [...new Set(paths.flatMap((p) => coveringEntries(p, entries)))];

/** How many of `projects` the entries in `paths` cover (the "N projects" a dialog announces). */
export const countCovered = (projects: readonly string[], paths: readonly string[]): number => projects.filter((p) => paths.some((e) => covers(e, p))).length;

/** What hiding `entries` reaches beyond the user's selection: loaded projects they cover that are not selected, the entries covering them, and a `$HOME` / `/` entry (`broad`). */
export function hideImpact(projects: readonly string[], entries: readonly string[], selected: ReadonlySet<string>, home: string | null): { extras: string[]; via: string[]; broad: string | null } {
  const extras = projects.filter((p) => !selected.has(p) && entries.some((e) => covers(e, p)));
  return { extras, via: entries.filter((e) => extras.some((x) => covers(e, x))), broad: entries.find((e) => e === "/" || e === home) ?? null };
}

/** "a, b and 3 more": the first `max` items, then the rest as a count. */
export const firstOf = (xs: readonly string[], max: number): string => (xs.length > max ? SAY().andMore(xs.slice(0, max).join(", "), xs.length - max) : xs.join(", "));

/** "Hid 3 projects."/ "Unhid 1 project." */
export const hiddenDoneText = (op: "add" | "remove", n: number): string => (op === "add" ? SAY().hid(n) : SAY().unhid(n));

/** User-facing text of a failed write; `reload` = the list changed elsewhere (412), so offer Reload. */
export function hiddenFailure(err: unknown): { text: string; reload: boolean } {
  if (!(err instanceof ApiWriteError)) return { text: err instanceof Error ? err.message : String(err), reload: false };
  if (err.status === 412) return { text: SAY().changed, reload: true };
  return { text: err.serverMessage, reload: false };
}

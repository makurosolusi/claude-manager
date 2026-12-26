import { words } from "../../lang/lang.ts";
import { unlink, type NoteCategory, type NoteItem, type Release } from "../../whatsnew/whatsnew.types.ts";

// Pure rules of the What's new page: search, the category filter, grouping, pinned highlights and jump links.

/** Chip order on the page and inside each release. */
export const CATEGORIES: readonly NoteCategory[] = ["new", "improved", "fixed", "breaking"];
export const CATEGORY_LABEL = words(
  { new: "New", improved: "Improved", fixed: "Fixed", breaking: "Breaking" },
  { new: "Baru", improved: "Lebih baik", fixed: "Diperbaiki", breaking: "Perlu diperhatikan" },
);
const ID_DAY = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" });
const SAY = words(
  { unreleased: "Unreleased", built: (day: string) => `built ${day}`, day: (iso: string) => iso },
  { unreleased: "Belum dirilis", built: (day) => `dibuat ${day}`, day: (iso) => (Number.isNaN(Date.parse(iso)) ? iso : ID_DAY.format(new Date(`${iso}T00:00:00`))) },
);
/** Highlights pinned on top of a release. */
export const PINNED_MAX = 3;

/** True while a search or a category narrows the list. */
export const isFiltering = (q: string, cats: ReadonlySet<NoteCategory>): boolean => q.trim() !== "" || cats.size > 0;

/** Case-insensitive match over title and body; an empty category set means every category. */
export function itemMatches(item: NoteItem, q: string, cats: ReadonlySet<NoteCategory>): boolean {
  if (cats.size > 0 && !cats.has(item.category)) return false;
  const needle = q.trim().toLowerCase();
  return needle === "" || unlink(item.title).toLowerCase().includes(needle) || unlink(item.body).toLowerCase().includes(needle);
}

/** The releases with only matching items; while filtering, releases left empty are dropped. */
export function filterReleases(releases: readonly Release[], q: string, cats: ReadonlySet<NoteCategory>): Release[] {
  if (!isFiltering(q, cats)) return [...releases];
  return releases
    .map((r) => ({ ...r, items: r.items.filter((i) => itemMatches(i, q, cats)) }))
    .filter((r) => r.items.length > 0);
}

/** The first highlights of a release, at most PINNED_MAX. */
export const pinnedOf = (r: Release): NoteItem[] => r.items.filter((i) => i.highlight).slice(0, PINNED_MAX);

/** The release's other items grouped by category in chip order; empty groups left out. */
export function groupByCategory(r: Release): { category: NoteCategory; items: NoteItem[] }[] {
  const pinned = new Set(pinnedOf(r).map((i) => i.id));
  const rest = r.items.filter((i) => !pinned.has(i.id));
  return CATEGORIES.map((category) => ({ category, items: rest.filter((i) => i.category === category) })).filter((g) => g.items.length > 0);
}

/** Jump links that stay inside the dashboard (`#/…`); anything else is never rendered as a link. */
export const jumpLinks = (item: NoteItem): NoteItem["links"] => item.links.filter((l) => l.href.startsWith("#/"));

/** Where Try it goes: the item's first jump link; null means no button. */
export const tryHref = (item: NoteItem): string | null => jumpLinks(item)[0]?.href ?? null;

/** "Unreleased" or "v3.22.0". */
export const releaseLabel = (r: Release): string => (r.version === null ? SAY().unreleased : `v${r.version}`);

/** The date line: "built 2026-12-14" for Unreleased, the release date otherwise, "" when unknown. */
export function releaseDate(r: Release): string {
  const iso = r.date?.slice(0, 10) ?? "";
  if (!iso) return "";
  const t = SAY();
  return r.version === null ? t.built(t.day(iso)) : t.day(iso);
}

/** A stable key per release. */
export const releaseKey = (r: Release): string => r.version ?? "unreleased";

/** Open at first: Unreleased and the newest release, or everything while filtering; older releases are collapsed. */
export function openAtFirst(releases: readonly Release[], index: number, filtering: boolean): boolean {
  if (filtering) return true;
  const newest = releases.findIndex((r) => r.version !== null);
  return releases[index]?.version === null || index === newest;
}

/** Toggles one category in the filter set (a new set, for React state). */
export function toggleCategory(cats: ReadonlySet<NoteCategory>, c: NoteCategory): Set<NoteCategory> {
  const next = new Set(cats);
  if (!next.delete(c)) next.add(c);
  return next;
}

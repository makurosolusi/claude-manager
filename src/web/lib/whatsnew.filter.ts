import { words } from "../../lang/lang.ts";
import { JUMP_LINK, unlink, type NoteCategory, type NoteItem, type Release, type WhatsnewSeen } from "../../whatsnew/whatsnew.types.ts";
import { unreadCount } from "../../whatsnew/whatsnew.view.ts";

// Pure rules of the What's new page: the header sentence, New marks, search, the category filter, grouping, pinned
// highlights, titles and jump links.

/** Lines of a group shown before "Show all". */
export const GROUP_LINES = 5;

const VISIT = words(
  {
    newest: (v: string) => `You have ${v}, the newest`, installed: (v: string) => `Installed version ${v}`,
    since: (n: number) => `${n} ${n === 1 ? "change" : "changes"} since your last visit`, none: "nothing new since your last visit",
    first: (n: number) => `first visit: ${n} ${n === 1 ? "change" : "changes"} to look at`, firstNone: "first visit",
  },
  {
    newest: (v) => `Anda memakai ${v}, yang terbaru`, installed: (v) => `Versi terpasang ${v}`,
    since: (n) => `${n} perubahan sejak kunjungan terakhir Anda`, none: "tidak ada yang baru sejak kunjungan terakhir Anda",
    first: (n) => `kunjungan pertama: ${n} perubahan untuk dilihat`, firstNone: "kunjungan pertama",
  },
);

/** The header verdict: the version (and that it is the newest, when known), then what changed since the last visit. */
export function visitVerdict(version: string, newest: boolean, visit: { seen: WhatsnewSeen; unread: number }): { level: "good" | "unknown"; title: string; line: string } {
  const t = VISIT();
  const n = visit.unread;
  const line = visit.seen.marked ? (n ? t.since(n) : t.none) : n ? t.first(n) : t.firstNone;
  return { level: newest ? "good" : "unknown", title: newest ? t.newest(version) : t.installed(version), line };
}

/** Whether `item` of `release` was not yet seen: the same rule the server counts with. */
export const isNewItem = (release: Release, item: NoteItem, seen: WhatsnewSeen): boolean => unreadCount([{ ...release, items: [item] }], seen) > 0;

const bare = (s: string) => unlink(s).replace(/\*\*|__|`/g, "").trim();

/**
 * The title and the rest of an item. A long title is cut with "…" and its body then repeats it in full, so the body's
 * first sentence becomes the title (light markdown) and what follows its line; nothing is said twice.
 */
export function headline(item: Pick<NoteItem, "title" | "body">): { title: string; rest: string; full: boolean } {
  const stem = bare(item.title);
  if (!stem.endsWith("…") || !bare(item.body).startsWith(stem.slice(0, -1))) return { title: item.title, rest: item.body, full: false };
  const [first = "", ...nested] = item.body.split("\n");
  const end = /[.!?](\*\*)?(?=\s|$)/.exec(first);
  const cut = end ? end.index + end[0].length : first.length;
  return { title: first.slice(0, cut), rest: [first.slice(cut).trim(), ...nested].filter(Boolean).join("\n"), full: true };
}

/** An item's title as plain words, never cut. */
export const plainTitle = (item: Pick<NoteItem, "title" | "body">): string => bare(headline(item).title);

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

/** `text` without a closing link to `href` that stands after a full stop: the Try it button beside it goes there. */
export function withoutClosingLink(text: string, href: string): string {
  const last = [...text.matchAll(JUMP_LINK)].at(-1);
  if (!last || last[2] !== href || text.slice(last.index + last[0].length).replace(/[\s.,;:]/g, "")) return text;
  const before = text.slice(0, last.index).trimEnd();
  return /[.!?](\*\*)?$/.test(before) ? before : text;
}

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

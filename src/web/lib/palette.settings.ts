import { fuzzyScore, wordHit, wordsOf } from "./palette.match.ts";
import type { PaletteItem } from "./palette.sources.ts";
import { ENTRY_WORDS, otherWordScore, SETTING_WORDS } from "./palette.words.ts";
import { ENTRIES, entryOnDashboard, namesOf, sectionOf } from "./settings.registry.ts";
import { settingsHref } from "./settings.routes.ts";
import { SETTINGS_NAV } from "./shell.routes.ts";

/** A Settings row and the words it is found by: its label, its keywords, and `text` (group, section and help). */
interface Row { item: PaletteItem; label: string[]; keywords: string[]; text: string[]; /** Its Indonesian words (palette.words.ts). */ words?: string }

const rows = (): Row[] => ENTRIES.filter(entryOnDashboard).flatMap((e) => {
  const section = sectionOf(e.section).label;
  const hint = `Settings › ${section}`;
  const text = wordsOf([e.group, section, e.help].filter(Boolean).join(" "));
  const entry: Row = {
    item: { id: `set:${e.id}`, group: "Settings", label: e.label, hint, href: settingsHref(e.section, { focus: e.id }), icon: SETTINGS_NAV.icon },
    label: wordsOf(e.label), keywords: wordsOf((e.keywords ?? []).join(" ")), text: [...text, ...wordsOf(namesOf(e).join(" "))], words: `${SETTING_WORDS[e.section] ?? ""} ${ENTRY_WORDS[e.id] ?? ""}`,
  };
  return [entry, ...(e.spots ?? []).map((s): Row => ({
    item: { id: `set:${e.id}:${s.id}`, group: "Settings", label: s.label, hint: `${hint} › ${e.label}`, href: settingsHref(e.section, { focus: s.id }), icon: SETTINGS_NAV.icon },
    label: wordsOf(s.label), keywords: wordsOf([...(s.keywords ?? []), e.label].join(" ")), text,
  }))];
});

/** Best fuzzyScore of `q` inside one of `words` that starts with q's first letter; letters never scatter across words, so long keyword lists add no noise. */
export const bestIn = (q: string, words: readonly string[]): number =>
  Math.max(-1, ...words.filter((w) => w[0] === q[0]?.toLowerCase()).map((w) => fuzzyScore(q, w)));

/**
 * Best first: every typed word starting a label or keyword word (scored like a run of consecutive letters), or one typed word
 * fuzzy inside a label word (a keyword word scores 1 less); then typed words found whole in the group, section or help;
 * then, with `typos`, a typo of a label or keyword word (see wordHit) at 0. -1 = no hit.
 */
function score(q: string, r: Row, typos: boolean): number {
  const terms = [...r.label, ...r.keywords];
  const flat = q.replace(/\s+/g, "");
  let s = wordHit(q, terms) === 2 ? 3 * flat.length : -1;
  if (!/\s/.test(q.trim())) s = Math.max(s, bestIn(flat, r.label), bestIn(flat, r.keywords) - 1);
  s = Math.max(s, otherWordScore(q, r.words));
  if (s >= 0) return s;
  const typed = wordsOf(q);
  if (typed.length && typed.every((w) => r.text.includes(w) || terms.some((x) => x.startsWith(w)))) return 1;
  return typos && wordHit(q, terms) === 1 ? 0 : -1;
}

/** Settings entries and their spots that match `q`, best first; nothing for an empty query. `typos: false` leaves out typo-only hits. */
export function settingItems(q: string, typos = true): PaletteItem[] {
  if (q.replace(/\s+/g, "") === "") return [];
  return rows()
    .map((r) => ({ r, s: score(q, r, typos) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.r.item);
}

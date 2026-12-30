import { Keyboard } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { signOf } from "../../shortcuts/shortcuts.chord.ts";
import { wordHit, wordsOf } from "./palette.match.ts";
import type { PaletteItem } from "./palette.sources.ts";
import { SHORTCUT_WORDS } from "./palette.words.ts";
import { settingsHref } from "./settings.routes.ts";
import { keyLabel, pressOf, type ActionId } from "./shortcuts.keys.ts";
import { ACTION_IDS, nameOfAction, namesOfAction } from "./shortcuts.list.ts";

// The page's shortcuts in the quick search: by name, by a word for all of them, or by the key itself. Enter opens the row in Settings.

const SAY = words({ group: "Shortcuts" }, { group: "Shortcut" });
export const shortcutGroupLabel = (): string => SAY().group;

/** `data-spot` of an action's row in Settings › Shortcuts, which `?focus=` scrolls to. */
export const shortcutSpot = (id: ActionId): string => `shortcut-${id}`;

/** Words that mean every shortcut: typed alone they list them all. */
const ANY = ["shortcuts", "keyboard", "pintasan", "tombol"];
const ANY_MIN_CHARS = 3;
/** Rows shown for a search that names one thing. */
const MAX = 6;

const MODS: Readonly<Record<string, "mod" | "alt" | "shift">> = {
  "⌘": "mod", "⌃": "mod", cmd: "mod", command: "mod", ctrl: "mod", control: "mod", "⌥": "alt", alt: "alt", opt: "alt", option: "alt", "⇧": "shift", shift: "shift",
};
interface Keys { key: string; mod: boolean; alt: boolean; shift: boolean }

/** "⌥V", "alt+v" or "option v" as keys; null when the text is not one key with something held. */
function keysIn(q: string): Keys | null {
  const held = { mod: false, alt: false, shift: false };
  let key = "";
  for (const part of q.toLowerCase().replace(/[⌘⌃⌥⇧]/g, " $& ").split(/[\s+]+/).filter(Boolean)) {
    if (Object.hasOwn(MODS, part)) held[MODS[part]!] = true;
    else if (part.length === 1 && !key) key = part;
    else return null;
  }
  return key && (held.mod || held.alt || held.shift) ? { key, ...held } : null;
}

/** 5 = the very keys, 4 = the same key with more held, -1 = another key. */
function keyScore(typed: Keys, id: ActionId): number {
  const p = pressOf(id, true); // the Mac press, where Cmd is `metaKey`: only what is held is compared
  if (!p.key || signOf(p.code) !== typed.key || (typed.mod && !p.metaKey) || (typed.alt && !p.altKey) || (typed.shift && !p.shiftKey)) return -1;
  return typed.mod === p.metaKey && typed.alt === p.altKey && typed.shift === p.shiftKey ? 5 : 4;
}

const isAny = (w: string): boolean => w.length >= ANY_MIN_CHARS && ANY.some((x) => x.startsWith(w));

/** 3 = its name on the page, 2 = its name in the other language, 1 = a word for all shortcuts, 0 = a typo of its name, -1 = no hit. */
function nameScore(q: string, id: ActionId, typos: boolean): number {
  const all = wordsOf(q), typed = all.filter((w) => !isAny(w)).join(" ");
  if (!typed) return all.length ? 1 : -1;
  if (wordHit(typed, wordsOf(nameOfAction(id))) === 2) return 3;
  const hit = wordHit(typed, wordsOf([...namesOfAction(id), SHORTCUT_WORDS[id]].join(" ")));
  return hit === 2 ? 2 : typos && hit === 1 ? 0 : -1;
}

const onMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");

/** The shortcuts that match `q`, best first, with the key each has now; nothing for an empty query. `typos: false` leaves out typo-only hits. */
export function shortcutItems(q: string, typos = true, mac = onMac()): PaletteItem[] {
  const keys = keysIn(q);
  const hits = ACTION_IDS
    .map((id) => ({ id, s: keys ? keyScore(keys, id) : nameScore(q, id, typos) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s);
  return (hits.every((x) => x.s === 1) ? hits : hits.slice(0, MAX)).map(({ id }) => ({
    id: `key:${id}`, group: "Shortcuts", label: nameOfAction(id), href: settingsHref("shortcuts", { focus: shortcutSpot(id) }), icon: Keyboard, shortcut: keyLabel(id, mac) || undefined,
  }));
}

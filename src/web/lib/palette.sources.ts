import { useEffect, useReducer, useState } from "react";
import type { Page, SessionRow } from "../../server/dashboard.types.ts";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { LucideIcon } from "lucide-react";
import { getJson } from "./api.client.ts";
import { NAV_ICON } from "./icon.map.ts";
import { managerPersona, personaFor } from "./bot.persona.ts";
import { callNameOf } from "./manager.callname.ts";
import { listManagers } from "./managers.client.ts";
import { fuzzyScore, wordHit, wordsOf } from "./palette.match.ts";
import { bestIn, settingItems } from "./palette.settings.ts";
import { otherWordScore, PAGE_WORDS } from "./palette.words.ts";
import { bothNames, INBOX_PARTS, INBOX_PATH, inboxPartHref, NAV_GROUPS, OFF_NAV_PAGES, SETTINGS_NAV } from "./shell.routes.ts";
import { TABLE_SEARCH_MAX_CHARS } from "./table.query.ts";

export const PALETTE_GROUPS = ["Actions", "Pages", "Settings", "Projects", "Chats", "Tasks", "Notes", "Documents", "Memory", "Reminders", "Files", "Managers", "Agents", "Divisions"] as const;
export type PaletteGroup = (typeof PALETTE_GROUPS)[number];
export interface PaletteItem {
  id: string;
  group: PaletteGroup;
  label: string;
  hint?: string;
  /** What was said that matches, under the label, and when. */
  said?: { line: string; marks: readonly [number, number][] };
  at?: string;
  href: string;
  /** An action row: Enter runs this instead of going to `href`. */
  run?: () => void;
  /** Extra words the query also matches (role id, project, manager nickname); never shown. */
  keywords?: string;
  /** Its words in Indonesian (palette.words.ts), matched from their first letters; never shown. */
  words?: string;
  /** A bot face for the row: agent or role name, and whether it runs as a manager. */
  face?: { name: string; manager?: boolean; icon?: string | null };
  /** Icon for rows without a face (pages). */
  icon?: LucideIcon;
  /** Division colour key, tinting the division icon. */
  color?: string | null;
  /** Shortcut that opens the thing this row acts on, shown beside the row on wide screens. */
  shortcut?: string;
}
/** Agents and divisions for the palette, from one /api/divisions read. */
export type PaletteTeam = Pick<DivisionsResponse, "items" | "pool">;

/** Rows shown per group matched here; palette.found.ts caps its own. */
const GROUP_MAX = { Actions: 4, Pages: 6, Settings: 6, Managers: 5, Agents: 6, Divisions: 4 } as const;
/** Typed-verb rows shown (palette.verbs.ts), ahead of the other Actions. */
const VERB_MAX = 6;
/** Wait after the last keystroke before asking the server for sessions. */
export const SESSION_DEBOUNCE_MS = 200;

/** Last folder of a path, POSIX or Windows (`C:\\work\\shop` → shop). */
export const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const base = baseName;

/** Pages with no sidebar row of their own; `hint` is the row they open under. */
const HIDDEN_PAGES: { path: string; label: string; icon: LucideIcon; hint?: string; keywords?: string }[] = [
  { path: "/roles", label: "Roles", icon: NAV_ICON.roles, hint: "Team" }, ...OFF_NAV_PAGES,
  { path: "/market", label: "Hire agents", icon: NAV_ICON.market, hint: "Team", keywords: "market marketplace hire" },
  // Settings, and the two pages that were sidebar rows before they moved into it.
  SETTINGS_NAV, { path: `${SETTINGS_NAV.path}/protection`, label: "Protection", icon: NAV_ICON.policy, hint: "Settings" },
  { path: `${SETTINGS_NAV.path}/claude-code`, label: "Claude Code", icon: NAV_ICON.claude, hint: "Settings" },
];
/** Old sidebar names and other words for a page, still found by typing them (by path: Workspace was Home, Activity was Logs, Overview was Analytics). */
const OLD_NAMES: Record<string, string> = { "/workspace": "home", "/remotes": "nodes", "/inbox": "conversations chats people messages contacts telegram", "/logs": "logs", "/analytics": "analytics", "/jobs": "schedule" };
/** One row per section (its tab names as keywords) and one per tab (hinting its section); hidden tabs are listed too. Names count in both languages. */
const pageItems = (): PaletteItem[] => [
  ...NAV_GROUPS.flatMap((g) => g.items.flatMap((i): PaletteItem[] => [
    { id: `p:nav:${i.path}`, group: "Pages", label: i.label, href: `#${i.path}`, icon: i.icon, keywords: [g.label, bothNames(i.label, ...(i.tabs ?? []).map((t) => t.label)), OLD_NAMES[i.path]].filter(Boolean).join(" "), words: (i.tabs ?? [i]).map((t) => PAGE_WORDS[t.path]).join(" ") },
    ...(i.tabs ?? []).map((t): PaletteItem => ({ id: `p:${t.path}`, group: "Pages", label: t.label, hint: i.label, href: `#${t.path}`, icon: i.icon, keywords: [bothNames(t.label), OLD_NAMES[t.path]].filter(Boolean).join(" "), words: PAGE_WORDS[t.path] })),
  ])),
  // The parts of the Inbox keep the names of the pages they were; Feedback stays out, since most computers have no reader for it.
  ...Object.entries(INBOX_PARTS).filter(([path]) => path !== "/feedback")
    .map(([path, p]): PaletteItem => ({ id: `p:${path}`, group: "Pages", label: p.label, hint: "Inbox", href: inboxPartHref(path), icon: NAV_GROUPS.flatMap((g) => g.items).find((i) => i.path === INBOX_PATH)!.icon, keywords: p.keywords, words: PAGE_WORDS[path] })),
  ...HIDDEN_PAGES.map((p): PaletteItem => ({ id: `p:${p.path}`, group: "Pages", label: p.label, hint: p.hint, href: `#${p.path}`, icon: p.icon, keywords: [bothNames(p.label), p.keywords].filter(Boolean).join(" "), words: PAGE_WORDS[p.path] })),
];
/** A manager by its call name ("parrot · shop-web"), or the name the owner gave it; the hint says which team and project, never a path. */
const managerItems = (ms: ManagerRow[]): PaletteItem[] =>
  ms.map((m) => {
    const who = managerPersona(m.agent ?? "manager");
    const project = base(m.cwd);
    return {
      id: `m:${m.id}`, group: "Managers", label: m.name ?? `${callNameOf(m, who.nickname)} · ${project}`, hint: `${m.division ? `${m.division} manager` : who.title} · ${project}`,
      href: `#/managers/${encodeURIComponent(m.id)}`, keywords: [m.callName, who.nickname, project, m.division, m.agent].filter(Boolean).join(" "), face: { name: m.agent ?? "manager", manager: true, icon: who.icon },
    };
  });
/** Agents by nickname (Cody), found by their role id too; Claude Code's own built-ins are left out. */
const agentItems = (team: PaletteTeam | undefined): PaletteItem[] =>
  (team?.pool ?? []).filter((a) => a.kind !== "builtin").map((a) => {
    const nick = personaFor(a.name, team!.pool).nickname;
    return { id: `a:${a.name}`, group: "Agents", label: nick, hint: nick === a.name ? a.description : a.name, href: `#/agents/${encodeURIComponent(a.name)}`, keywords: a.name, face: { name: a.name } };
  });
/** Divisions by name, found by their manager's nickname too. */
const divisionItems = (team: PaletteTeam | undefined): PaletteItem[] =>
  (team?.items ?? []).map((d) => {
    const nick = personaFor(d.manager, team!.pool).nickname;
    return { id: `d:${d.id}`, group: "Divisions", label: d.name, hint: `${nick} · ${d.roster.length} ${d.roster.length === 1 ? "agent" : "agents"}`, href: `#/divisions/${encodeURIComponent(d.id)}`, keywords: `${nick} ${d.id}`, color: d.color ?? "slate" };
  });

/**
 * A keyword hit ranks just below the same hit on the label; -1 = no hit. Matched word by word, like Settings (bestIn): every typed
 * word starting a keyword word, or one typed word fuzzy inside one keyword word. Letters never scatter across words, so the Inbox
 * tabs "Messages … Contacts" are no hit for "mic".
 */
export const keywordScore = (q: string, words: string | undefined): number => {
  if (!words) return -1;
  const list = wordsOf(words);
  const flat = q.replace(/\s+/g, "");
  const s = /\s/.test(q.trim()) ? (wordHit(q, list) === 2 ? 3 * flat.length : -1) : bestIn(flat, list);
  return s < 0 ? -1 : Math.max(0, s - 1);
};
/** Label or keyword hit; failing both and with `typos`, a typo of a label or keyword word (see wordHit) scores 0. */
const itemScore = (q: string, it: PaletteItem, typos: boolean): number => {
  const s = Math.max(fuzzyScore(q, it.label), keywordScore(q, it.keywords), otherWordScore(q, it.words));
  return s >= 0 ? s : typos && wordHit(q, wordsOf(`${it.label} ${it.keywords ?? ""}`)) >= 0 ? 0 : -1;
};
const rank = (q: string, items: PaletteItem[], typos = false) => q.replace(/\s+/g, "") === "" ? items : items
  .map((it) => ({ it, s: itemScore(q, it, typos) }))
  .filter((x) => x.s >= 0)
  .sort((a, b) => b.s - a.s)
  .map((x) => x.it);

/** Merges the sources into one flat list in PALETTE_GROUPS order; typed verbs come first, unranked, in Actions. Settings show only for a query (palette.settings.ts). Pages, managers, agents and divisions are fuzzy-filtered here (name or keywords); `found` (palette.found.ts) arrives already matched. */
export function mergeItems(q: string, managers: ManagerRow[], found: readonly PaletteItem[], team?: PaletteTeam, actions: PaletteItem[] = [], verbs: PaletteItem[] = []): PaletteItem[] {
  const ranked = (typos: boolean) => [
    ...rank(q, actions, typos).slice(0, GROUP_MAX.Actions),
    ...rank(q, pageItems(), typos).slice(0, GROUP_MAX.Pages),
    ...settingItems(q, typos).slice(0, GROUP_MAX.Settings),
    ...rank(q, managerItems(managers), typos).slice(0, GROUP_MAX.Managers),
    ...rank(q, agentItems(team), typos).slice(0, GROUP_MAX.Agents),
    ...rank(q, divisionItems(team), typos).slice(0, GROUP_MAX.Divisions),
  ];
  const exact = ranked(false);
  // Typo hits only when nothing matched for real, so a near-miss in an earlier group never sits above a real hit in a later one.
  const all = [...verbs.slice(0, VERB_MAX), ...(exact.length || (q.trim() && found.length) ? exact : ranked(true)), ...found];
  return PALETTE_GROUPS.flatMap((g) => all.filter((i) => i.group === g)); // the cursor walks this list, so it has the order on screen
}

/** Splits a flat list into groups, keeping each item's flat index (the keyboard cursor runs over the flat list). */
export function groupItems(items: PaletteItem[]): { group: PaletteGroup; rows: { item: PaletteItem; index: number }[] }[] {
  return PALETTE_GROUPS
    .map((group) => ({ group, rows: items.flatMap((item, index) => (item.group === group ? [{ item, index }] : [])) }))
    .filter((g) => g.rows.length > 0);
}

export interface PaletteState { open: boolean; query: string; active: number }
export type PaletteAction = { type: "toggle" | "open" | "close" } | { type: "query"; query: string } | { type: "move"; dir: 1 | -1; count: number };
export const PALETTE_INIT: PaletteState = { open: false, query: "", active: 0 };

/** Keyboard model: open/close reset query and cursor; Up/Down wrap around the result count; typing resets the cursor to the first hit. */
export function paletteReducer(s: PaletteState, a: PaletteAction): PaletteState {
  switch (a.type) {
    case "toggle": return s.open ? PALETTE_INIT : { ...PALETTE_INIT, open: true };
    case "open": return s.open ? s : { ...PALETTE_INIT, open: true };
    case "close": return PALETTE_INIT;
    case "query": return { ...s, query: a.query.slice(0, TABLE_SEARCH_MAX_CHARS), active: 0 };
    case "move": return a.count < 1 ? s : { ...s, active: (s.active + a.dir + a.count) % a.count };
  }
}

export type FailState = Record<"managers" | "sessions" | "team", boolean>;
/** Tracks a load failure per source, so a later success of one source never hides the other's failure. */
export const failReducer = (s: FailState, a: { src: keyof FailState; failed: boolean }): FailState => ({ ...s, [a.src]: a.failed });

/** Managers, agents and divisions (once, on mount) and sessions (debounced, stale requests aborted) for the palette; `failed` is true when any request errored. */
export function usePaletteData(query: string) {
  const [managers, setManagers] = useState<ManagerRow[]>([]);
  const [team, setTeam] = useState<PaletteTeam>();
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [fail, setFail] = useReducer(failReducer, { managers: false, sessions: false, team: false });
  useEffect(() => {
    let live = true;
    listManagers().then((r) => { if (live) setManagers(r.managers); }, () => { if (live) setFail({ src: "managers", failed: true }); });
    getJson<DivisionsResponse>("/api/divisions").then((r) => { if (live) setTeam(r); }, (e) => { if (live) { console.warn("palette: agents and divisions failed to load", e); setFail({ src: "team", failed: true }); } });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    const ctl = new AbortController();
    const q = query.trim().slice(0, TABLE_SEARCH_MAX_CHARS);
    const timer = setTimeout(() => {
      getJson<Page<SessionRow>>("/api/sessions", { q, pageSize: 8 }, ctl.signal).then(
        (r) => { setSessions(r.items); setFail({ src: "sessions", failed: false }); },
        (e) => { if (!ctl.signal.aborted) { console.warn("palette: session search failed", e); setFail({ src: "sessions", failed: true }); } },
      );
    }, SESSION_DEBOUNCE_MS);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [query]);
  return { managers, sessions, team, failed: fail.managers || fail.sessions || fail.team };
}

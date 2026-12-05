import { useEffect, useReducer, useState } from "react";
import type { Page, SessionRow } from "../../server/dashboard.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { getJson } from "./api.client.ts";
import { listManagers } from "./managers.client.ts";
import { fuzzyScore } from "./palette.match.ts";
import { NAV_GROUPS, OFF_NAV_PAGES, SETTINGS_NAV } from "./shell.routes.ts";
import { TABLE_SEARCH_MAX_CHARS } from "./table.query.ts";

export const PALETTE_GROUPS = ["Pages", "Managers", "Sessions"] as const;
export type PaletteGroup = (typeof PALETTE_GROUPS)[number];
export interface PaletteItem { id: string; group: PaletteGroup; label: string; hint?: string; href: string }

/** Rows shown per group; sessions are capped by the request's pageSize. */
const GROUP_MAX: Record<PaletteGroup, number> = { Pages: 6, Managers: 5, Sessions: 8 };
/** Wait after the last keystroke before asking the server for sessions. */
export const SESSION_DEBOUNCE_MS = 200;

const base = (p: string) => p.split("/").filter(Boolean).pop() ?? p;

/** Pages with no sidebar row of their own; `hint` is the row they open under. */
const HIDDEN_PAGES = [
  { path: "/roles", label: "Roles", hint: "Agents" }, ...OFF_NAV_PAGES.map((p) => ({ ...p, hint: "Agents" })),
  // Settings, and the two pages that were sidebar rows before they moved into it.
  { path: SETTINGS_NAV.path, label: SETTINGS_NAV.label }, { path: `${SETTINGS_NAV.path}/protection`, label: "Protection", hint: "Settings" },
  { path: `${SETTINGS_NAV.path}/claude-code`, label: "Claude Code", hint: "Settings" },
];
const pageItems = (): PaletteItem[] =>
  [...NAV_GROUPS.flatMap((g) => g.items.map((i) => ({ path: i.path, label: i.label, hint: g.label }))), ...HIDDEN_PAGES]
    .map((p) => ({ id: `p:${p.path}`, group: "Pages" as const, label: p.label, hint: p.hint, href: `#${p.path}` }));
const managerItems = (ms: ManagerRow[]): PaletteItem[] =>
  ms.map((m) => ({ id: `m:${m.id}`, group: "Managers" as const, label: m.name ?? base(m.cwd), hint: m.cwd, href: `#/managers/${encodeURIComponent(m.id)}` }));
const sessionItems = (ss: SessionRow[]): PaletteItem[] =>
  ss.map((s) => ({ id: `s:${s.id}`, group: "Sessions" as const, label: s.title ?? s.id.slice(0, 8), hint: s.project_cwd ? base(s.project_cwd) : undefined, href: `#/sessions/${encodeURIComponent(s.id)}` }));

const rank = (q: string, items: PaletteItem[]) => q.replace(/\s+/g, "") === "" ? items : items
  .map((it) => ({ it, s: fuzzyScore(q, it.label) }))
  .filter((x) => x.s >= 0)
  .sort((a, b) => b.s - a.s)
  .map((x) => x.it);

/** Merges the three sources into one flat list ordered Pages, Managers, Sessions. Pages and managers are fuzzy-filtered here; sessions arrive already filtered by the server. */
export function mergeItems(q: string, managers: ManagerRow[], sessions: SessionRow[]): PaletteItem[] {
  return [
    ...rank(q, pageItems()).slice(0, GROUP_MAX.Pages),
    ...rank(q, managerItems(managers)).slice(0, GROUP_MAX.Managers),
    ...sessionItems(sessions).slice(0, GROUP_MAX.Sessions),
  ];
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

export type FailState = Record<"managers" | "sessions", boolean>;
/** Tracks a load failure per source, so a later success of one source never hides the other's failure. */
export const failReducer = (s: FailState, a: { src: keyof FailState; failed: boolean }): FailState => ({ ...s, [a.src]: a.failed });

/** Managers (once, on mount) and sessions (debounced, stale requests aborted) for the palette; `failed` is true when either request errored. */
export function usePaletteData(query: string) {
  const [managers, setManagers] = useState<ManagerRow[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [fail, setFail] = useReducer(failReducer, { managers: false, sessions: false });
  useEffect(() => {
    let live = true;
    listManagers().then((r) => { if (live) setManagers(r.managers); }, () => { if (live) setFail({ src: "managers", failed: true }); });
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
  return { managers, sessions, failed: fail.managers || fail.sessions };
}

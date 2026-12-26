import { useCallback, useEffect, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { GitChip } from "../../server/workspace.git.ts";
import type { SidebarDoc } from "../../server/workspace.sidebar.types.ts";
import type { ProjectsResponse } from "../../server/dashboard.types.ts";
import { getJson } from "./api.client.ts";
import { awaitRead, type Entry } from "./api.store.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { apiJson, whyFailed } from "./workspace.files.ts";
import { emptySidebar, type Edit } from "./workspace.sidebar.ops.ts";
import { createSidebarSync, type SidebarSync } from "./workspace.sidebar.sync.ts";
import { NO_FILTERS, type Filters, type SortMode } from "./workspace.sidebar.model.ts";
import type { Tidy } from "./workspace.sidebar.others.ts";
import { startOfDay } from "./workspace.hero.ts";

// Data hooks of the projects sidebar: the shared document (GET/PUT with an etag), the per-project facts that refresh on
// focus (git chips, today's cost, last activity) and the UI choices kept in this browser.

const SAY = words(
  { noLoad: (why: string) => `Could not load your project groups: ${why}` },
  { noLoad: (why) => `Grup proyek tidak bisa dimuat: ${why}` },
);
const GIT_URL = "/api/workspace/git";
/** How far back "active 3d ago" looks for projects with no live chat. */
export const ACTIVE_LOOKBACK_DAYS = 30;
const PROJECTS_PAGE = 200;
const DAY_MS = 86_400_000;
/** Least time between two focus refreshes of the project facts. */
export const FOCUS_REFRESH_MS = 15_000;

/** Waits between tries of a failed document read; the last one repeats. */
const RETRY_MS = [2_000, 5_000, 15_000, 30_000];

/** The copies of the document on this page (the projects pane's, the header menu's): a save by one shows in the others. */
const copies = new Set<SidebarSync>();
/** The last document and project facts read: what a page shows while it reads them again. */
let lastDoc: SidebarDoc | undefined;
let lastFacts: ProjectFacts = { git: {}, cost: {}, lastActive: {}, known: false };
/** `lastDoc` comes from an earlier visit and has not been read since. */
let restoredDoc = false;

/** Takes the sidebar document kept from an earlier visit out of `entries`, to be drawn until its read; without one there, none is. */
export function seedSidebar(entries: Entry[]): Entry[] {
  const kept = entries.find((e) => e.path === "/api/workspace/sidebar")?.data as { doc: SidebarDoc } | undefined;
  lastDoc = kept?.doc;
  restoredDoc = !!kept;
  return entries.filter((e) => e.path !== "/api/workspace/sidebar");
}

/**
 * The sidebar document (queue and etag logic: workspace.sidebar.sync.ts). `apply` shows an edit at once, then saves it;
 * `reload` reads it again (call it when the project list changed). `onRemovedChange` runs when a save here, or the re-read
 * after a 412, finds the stored "removed from the Workspace" list changed: the server filters that list out of the project
 * list, so whoever holds the project list must read it again. Changes made in another tab are only seen at the next such read.
 */
export function useSidebarDoc(onRemovedChange?: () => void): { doc: SidebarDoc; loaded: boolean; error: string | null; apply: (edit: Edit) => void; reload: () => void; clearError: () => void } {
  const [doc, setDoc] = useState<SidebarDoc>(() => lastDoc ?? emptySidebar());
  // A document shown from memory is not edited before its own read answered: an edit made earlier waits for it.
  const [first] = useState(() => {
    let open = () => {};
    const answered = new Promise<void>((resolve) => { open = resolve; });
    return { answered, open, waiting: lastDoc !== undefined, held: lastDoc !== undefined, read: false };
  });
  const [loaded, setLoaded] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [failing, setFailing] = useState(false);
  /** Failed reads in a row, and whether he closed the note about them. */
  const outage = useRef({ misses: 0, closed: false });
  const onRead = useCallback((failure: string | null) => {
    setFailing(failure !== null);
    if (failure === null) {
      outage.current = { misses: 0, closed: false };
      first.read = true;
      setReadError(null);
      return;
    }
    // Rows from an earlier read are still on screen: a single miss is not worth a note.
    const quiet = ++outage.current.misses === 1 && (first.held || first.read);
    if (!quiet && !outage.current.closed) setReadError(failure);
  }, [first]);
  const changed = useRef(onRemovedChange);
  changed.current = onRemovedChange;
  const [sync] = useState(() => {
    const own = createSidebarSync({ onDoc: setDoc, onError: setSaveError, onRead, onRemovedChange: () => changed.current?.(), onSaved: (v) => { for (const c of copies) if (c !== own) c.adopt(v); } }, lastDoc);
    return own;
  });
  useEffect(() => { copies.add(sync); return () => void copies.delete(sync); }, [sync]);
  useEffect(() => {
    // Held by the effect, not by a state initializer: StrictMode runs those twice and one hold would never be released.
    const release = restoredDoc ? awaitRead() : undefined;
    const answer = () => { first.waiting = false; first.open(); release?.(); setLoaded(true); restoredDoc = false; };
    // StrictMode runs this twice: only the run that stays counts its result, so one failure is not two.
    let alive = true;
    sync.load().then(
      () => { if (alive) onRead(null); answer(); },
      (e: unknown) => { if (alive) onRead(SAY().noLoad(whyFailed(e))); answer(); },
    );
    return () => { alive = false; };
  }, [sync]);
  // A failed read is tried again by itself: later each time while the page is visible, and at once when he is back or online.
  useEffect(() => {
    if (!failing) return;
    const retry = () => sync.reload();
    const stop = startVisiblePoll(retry, () => RETRY_MS[Math.min(outage.current.misses, RETRY_MS.length) - 1]!);
    window.addEventListener("focus", retry);
    window.addEventListener("online", retry);
    return () => { stop(); window.removeEventListener("focus", retry); window.removeEventListener("online", retry); };
  }, [failing, sync]);
  useEffect(() => { if (first.read) lastDoc = doc; }, [doc, loaded]);
  const apply = useCallback((edit: Edit) => { if (first.waiting) void first.answered.then(() => sync.apply(edit)); else sync.apply(edit); }, [sync]);
  const clearError = useCallback(() => {
    setSaveError(null);
    setReadError((shown) => { if (shown) outage.current.closed = true; return null; });
  }, []);
  return { doc, loaded, error: saveError ?? readError, apply, reload: useCallback(() => { void sync.reload(); }, [sync]), clearError };
}

/** Per-project facts, read on mount and whenever the page regains focus (never on a timer per row). */
export interface ProjectFacts { git: Record<string, GitChip | null>; cost: Record<string, number>; lastActive: Record<string, string | null>; /** `lastActive` was read at least once. */ known: boolean }

const byProject = <T,>(r: ProjectsResponse, pick: (row: ProjectsResponse["items"][number]) => T) => Object.fromEntries(r.items.map((row) => [row.project, pick(row)]));

export function useProjectFacts(): ProjectFacts {
  const [facts, setFacts] = useState<ProjectFacts>(() => lastFacts);
  useEffect(() => { lastFacts = facts; }, [facts]);
  useEffect(() => {
    let alive = true;
    const read = (fresh: boolean) => {
      const now = new Date();
      // Two aggregate queries over all projects (today's cost, last request in the lookback), not one per row.
      const usage = (since: string) => getJson<ProjectsResponse>("/api/projects", { since, hidden: "include", pageSize: PROJECTS_PAGE });
      void Promise.allSettled([
        apiJson<{ chips: Record<string, GitChip | null> }>("GET", `${GIT_URL}${fresh ? "?fresh=1" : ""}`),
        usage(startOfDay(now)),
        usage(new Date(now.getTime() - ACTIVE_LOOKBACK_DAYS * DAY_MS).toISOString()),
      ]).then(([git, today, recent]) => {
        if (!alive) return;
        for (const r of [git, today, recent]) if (r.status === "rejected") console.warn(`workspace sidebar: project facts unavailable: ${whyFailed(r.reason)}`);
        setFacts((f) => ({
          git: git.status === "fulfilled" ? git.value.chips : f.git,
          cost: today.status === "fulfilled" ? byProject(today.value, (row) => row.cost_usd) : f.cost,
          lastActive: recent.status === "fulfilled" ? byProject(recent.value, (row) => row.last_ts) : f.lastActive,
          known: f.known || recent.status === "fulfilled",
        }));
      });
    };
    read(false);
    let last = Date.now();
    // Focus comes often (every window switch): re-read at most once per FOCUS_REFRESH_MS.
    const onFocus = () => { if (Date.now() - last < FOCUS_REFRESH_MS) return; last = Date.now(); read(true); };
    window.addEventListener("focus", onFocus);
    return () => { alive = false; window.removeEventListener("focus", onFocus); };
  }, []);
  return facts;
}

/** UI choices that stay in this browser: the pane collapsed to its strip, folded groups, sort and filters. */
export interface SidebarPrefs { collapsed: boolean; folded: string[]; sort: SortMode; filters: Filters;
  /** The chat last open per project: a click on the project row selects it. */
  lastChat: Record<string, string>;
  /** The monthly offer to take leftover projects off the list. */
  tidy: Tidy | null;
  /** The Workspace board opens on this view. */
  boardView: "status" | "tag" }
export const PREFS_KEY = "cm-workspace-sidebar";
export const DEFAULT_PREFS: SidebarPrefs = { collapsed: false, folded: [], sort: "manual", filters: NO_FILTERS, lastChat: {}, tidy: null, boardView: "status" };

/** Parses stored prefs; anything unreadable falls back to the defaults field by field. */
export function parsePrefs(text: string | null | undefined): SidebarPrefs {
  let raw: Partial<SidebarPrefs> = {};
  try { raw = text ? (JSON.parse(text) as Partial<SidebarPrefs>) : {}; } catch { return DEFAULT_PREFS; } // a hand-edited or old value: start fresh
  const f = (raw.filters ?? {}) as Partial<Filters>;
  return {
    collapsed: raw.collapsed === true,
    folded: Array.isArray(raw.folded) ? raw.folded.filter((x): x is string => typeof x === "string") : [],
    sort: raw.sort === "name" || raw.sort === "newest" ? raw.sort : "manual", // an old "recent" (a sort long gone) reads as manual
    filters: {
      status: Array.isArray(f.status) ? f.status.filter((s) => s === "working" || s === "needs" || s === "failed" || s === "idle") : [],
      group: typeof f.group === "string" ? f.group : null,
      idleDays: typeof f.idleDays === "number" && f.idleDays > 0 ? f.idleDays : null,
    },
    lastChat: Object.fromEntries(Object.entries(raw.lastChat && typeof raw.lastChat === "object" ? raw.lastChat : {}).filter((e): e is [string, string] => typeof e[1] === "string")),
    tidy: typeof raw.tidy?.at === "number" ? { at: raw.tidy.at, done: raw.tidy.done === true } : null,
    boardView: raw.boardView === "tag" ? "tag" : "status",
  };
}

/** Prefs read after mount (never during render: there may be no localStorage there), written on every change. */
export function useSidebarPrefs(): [SidebarPrefs, (fn: (p: SidebarPrefs) => SidebarPrefs) => void] {
  const [prefs, setPrefs] = useState<SidebarPrefs>(DEFAULT_PREFS);
  useEffect(() => {
    try { setPrefs(parsePrefs(localStorage.getItem(PREFS_KEY))); } catch { /* storage blocked: defaults for this page view */ }
  }, []);
  const update = useCallback((fn: (p: SidebarPrefs) => SidebarPrefs) => setPrefs((p) => {
    const next = fn(p);
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch { /* storage blocked: the choice holds for this page view */ }
    return next;
  }), []);
  return [prefs, update];
}

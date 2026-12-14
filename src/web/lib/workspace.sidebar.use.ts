import { useCallback, useEffect, useRef, useState } from "react";
import type { GitChip } from "../../server/workspace.git.ts";
import type { SidebarDoc } from "../../server/workspace.sidebar.types.ts";
import type { ProjectsResponse } from "../../server/dashboard.types.ts";
import { getJson } from "./api.client.ts";
import { apiJson, whyFailed } from "./workspace.files.ts";
import { emptySidebar, type Edit } from "./workspace.sidebar.ops.ts";
import { createSidebarSync } from "./workspace.sidebar.sync.ts";
import { NO_FILTERS, type Filters, type SidebarModel, type SortMode } from "./workspace.sidebar.model.ts";
import { heldOf, holdOrder, type HeldOrder } from "./workspace.sidebar.order.ts";
import { startOfDay } from "./workspace.hero.ts";

// Data hooks of the projects sidebar: the shared document (GET/PUT with an etag), the per-project facts that refresh on
// focus (git chips, today's cost, last activity) and the UI choices kept in this browser.

const GIT_URL = "/api/workspace/git";
/** How far back "active 3d ago" looks for projects with no live chat. */
export const ACTIVE_LOOKBACK_DAYS = 30;
const PROJECTS_PAGE = 200;
const DAY_MS = 86_400_000;
/** Least time between two focus refreshes of the project facts. */
export const FOCUS_REFRESH_MS = 15_000;

/**
 * The sidebar document (queue and etag logic: workspace.sidebar.sync.ts). `apply` shows an edit at once, then saves it;
 * `reload` reads it again (call it when the project list changed). `onRemovedChange` runs when a save here, or the re-read
 * after a 412, finds the stored "removed from the Workspace" list changed: the server filters that list out of the project
 * list, so whoever holds the project list must read it again. Changes made in another tab are only seen at the next such read.
 */
export function useSidebarDoc(onRemovedChange?: () => void): { doc: SidebarDoc; loaded: boolean; error: string | null; apply: (edit: Edit) => void; reload: () => void; clearError: () => void } {
  const [doc, setDoc] = useState<SidebarDoc>(emptySidebar);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = useRef(onRemovedChange);
  changed.current = onRemovedChange;
  const [sync] = useState(() => createSidebarSync({ onDoc: setDoc, onError: setError, onRemovedChange: () => changed.current?.() }));
  useEffect(() => { sync.load().then(() => setLoaded(true), (e: unknown) => { setLoaded(true); setError(`Could not load your project groups: ${whyFailed(e)}`); }); }, [sync]);
  return { doc, loaded, error, apply: sync.apply, reload: useCallback(() => { void sync.reload(); }, [sync]), clearError: useCallback(() => setError(null), []) };
}

/** Per-project facts, read on mount and whenever the page regains focus (never on a timer per row). */
export interface ProjectFacts { git: Record<string, GitChip | null>; cost: Record<string, number>; lastActive: Record<string, string | null> }

const byProject = <T,>(r: ProjectsResponse, pick: (row: ProjectsResponse["items"][number]) => T) => Object.fromEntries(r.items.map((row) => [row.project, pick(row)]));

export function useProjectFacts(): ProjectFacts {
  const [facts, setFacts] = useState<ProjectFacts>({ git: {}, cost: {}, lastActive: {} });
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

/** UI choices that stay in this browser: the pane collapsed to its strip, folded groups, projects with "+N more" open, sort and filters. */
export interface SidebarPrefs { collapsed: boolean; folded: string[]; expanded: string[]; sort: SortMode; filters: Filters }
export const PREFS_KEY = "cm-workspace-sidebar";
export const DEFAULT_PREFS: SidebarPrefs = { collapsed: false, folded: [], expanded: [], sort: "manual", filters: NO_FILTERS };

/** Parses stored prefs; anything unreadable falls back to the defaults field by field. */
export function parsePrefs(text: string | null | undefined): SidebarPrefs {
  let raw: Partial<SidebarPrefs> = {};
  try { raw = text ? (JSON.parse(text) as Partial<SidebarPrefs>) : {}; } catch { return DEFAULT_PREFS; } // a hand-edited or old value: start fresh
  const f = (raw.filters ?? {}) as Partial<Filters>;
  return {
    collapsed: raw.collapsed === true,
    folded: Array.isArray(raw.folded) ? raw.folded.filter((x): x is string => typeof x === "string") : [],
    expanded: Array.isArray(raw.expanded) ? raw.expanded.filter((x): x is string => typeof x === "string") : [],
    sort: raw.sort === "name" ? "name" : "manual", // the old live "recent" sort is gone: it reads as manual
    filters: {
      status: Array.isArray(f.status) ? f.status.filter((s) => s === "working" || s === "needs" || s === "idle") : [],
      group: typeof f.group === "string" ? f.group : null,
      idleDays: typeof f.idleDays === "number" && f.idleDays > 0 ? f.idleDays : null,
    },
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

/**
 * The model with chat rows held still while `holding` (the pointer is over the tree, or a menu is open). The owner's own
 * order edits (a changed `chatOrder` or chat pins) show at once; anything else waits until the hold ends.
 */
export function useHeldModel(model: SidebarModel, doc: SidebarDoc, holding: boolean): SidebarModel {
  const held = useRef<{ order: HeldOrder; chatOrder: SidebarDoc["chatOrder"]; pins: string[] } | null>(null);
  const own = held.current && (held.current.chatOrder !== doc.chatOrder || held.current.pins !== doc.pinnedChats);
  if (holding && held.current && !own) return holdOrder(model, held.current.order);
  held.current = { order: heldOf(model), chatOrder: doc.chatOrder, pins: doc.pinnedChats };
  return model;
}

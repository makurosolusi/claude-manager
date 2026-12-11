import { useCallback, useEffect, useRef, useState } from "react";
import type { GitChip } from "../../server/workspace.git.ts";
import type { SidebarDoc } from "../../server/workspace.sidebar.types.ts";
import type { ProjectsResponse } from "../../server/dashboard.types.ts";
import { getJson } from "./api.client.ts";
import { apiJson, FilesError, whyFailed } from "./workspace.files.ts";
import { emptySidebar, removedChanged, type Edit } from "./workspace.sidebar.ops.ts";
import { NO_FILTERS, type Filters, type SortMode } from "./workspace.sidebar.model.ts";
import { startOfDay } from "./workspace.hero.ts";

// Data hooks of the projects sidebar: the shared document (GET/PUT with an etag), the per-project facts that refresh on
// focus (git chips, today's cost, last activity) and the UI choices kept in this browser.

const SIDEBAR_URL = "/api/workspace/sidebar";
const GIT_URL = "/api/workspace/git";
const STALE = 412;
/** How far back "active 3d ago" looks for projects with no live chat. */
export const ACTIVE_LOOKBACK_DAYS = 30;
const PROJECTS_PAGE = 200;
const DAY_MS = 86_400_000;
/** Least time between two focus refreshes of the project facts. */
export const FOCUS_REFRESH_MS = 15_000;

interface View { doc: SidebarDoc; etag: string }

/**
 * The sidebar document. `apply` shows an edit at once, then saves it; a 412 re-reads and re-applies it once.
 * `onRemovedChange` runs when the stored "removed from the Workspace" list changes after the first read (saved here, or
 * by another tab): the server filters that list out of the project list, so whoever holds the project list must read it again.
 */
export function useSidebarDoc(onRemovedChange?: () => void): { doc: SidebarDoc; loaded: boolean; error: string | null; apply: (edit: Edit) => void; clearError: () => void } {
  const [doc, setDoc] = useState<SidebarDoc>(emptySidebar);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const server = useRef<View | null>(null);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const changed = useRef(onRemovedChange);
  changed.current = onRemovedChange;
  /** Takes a stored view as the server's state, telling the owner of the project list when its removed list moved. */
  const take = useCallback((v: View) => {
    const was = server.current;
    server.current = v;
    if (was && removedChanged(was.doc.removed, v.doc.removed)) changed.current?.();
  }, []);
  const load = useCallback(() => apiJson<View>("GET", SIDEBAR_URL).then((v) => { take(v); setDoc(v.doc); setLoaded(true); return v; }), [take]);
  useEffect(() => { load().catch((e: unknown) => { setLoaded(true); setError(`Could not load your project groups: ${whyFailed(e)}`); }); }, [load]);
  const save = useCallback(async (edit: Edit, retry: boolean): Promise<void> => {
    const base = server.current ?? (await load());
    try {
      take(await apiJson<View>("PUT", SIDEBAR_URL, { json: edit(base.doc), headers: { "If-Match": base.etag } }));
    } catch (e) {
      if (retry && e instanceof FilesError && e.status === STALE) { await load(); return save(edit, false); }
      throw e;
    }
  }, [load, take]);
  const apply = useCallback((edit: Edit) => {
    setDoc((d) => edit(d));
    chain.current = chain.current.then(() => save(edit, true)).catch((e: unknown) => {
      setError(`Could not save the sidebar change: ${whyFailed(e)}`);
      if (server.current) setDoc(server.current.doc); // show what is really stored
    });
  }, [save]);
  return { doc, loaded, error, apply, clearError: useCallback(() => setError(null), []) };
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

/** UI choices that stay in this browser: the pane collapsed to its strip, folded groups, sort and filters. */
export interface SidebarPrefs { collapsed: boolean; folded: string[]; sort: SortMode; filters: Filters }
export const PREFS_KEY = "cm-workspace-sidebar";
export const DEFAULT_PREFS: SidebarPrefs = { collapsed: false, folded: [], sort: "manual", filters: NO_FILTERS };

/** Parses stored prefs; anything unreadable falls back to the defaults field by field. */
export function parsePrefs(text: string | null | undefined): SidebarPrefs {
  let raw: Partial<SidebarPrefs> = {};
  try { raw = text ? (JSON.parse(text) as Partial<SidebarPrefs>) : {}; } catch { return DEFAULT_PREFS; } // a hand-edited or old value: start fresh
  const f = (raw.filters ?? {}) as Partial<Filters>;
  return {
    collapsed: raw.collapsed === true,
    folded: Array.isArray(raw.folded) ? raw.folded.filter((x): x is string => typeof x === "string") : [],
    sort: raw.sort === "recent" || raw.sort === "name" ? raw.sort : "manual",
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

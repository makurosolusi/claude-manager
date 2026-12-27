import type { Database } from "bun:sqlite";
import { basename } from "node:path";
import { maskText } from "../claude/secret.mask.ts";
import { readBrain } from "../brain/brain.store.ts";
import { BRAIN_SECTIONS, type BrainItem } from "../brain/brain.types.ts";
import { sameFolder } from "../storage/path.same.ts";
import { canonKey } from "../tasks/tasks.samefolder.ts";
import { OPEN_STATUSES, taskRef } from "../tasks/tasks.types.ts";
import type { CentralOverview, CentralProject, ManagerRecord } from "./host.types.ts";
import { projectKeyOf, projectRootOf } from "./pins.ts";

// T-854 `central.overview`: what Central reads to think with the owner across every project on this host: each project's manager,
// open tasks, latest reports and brain headlines. Capped and masked, so the whole answer stays a short read.

/** At most this many projects, most recently active first. */
export const OVERVIEW_PROJECTS_MAX = 12;
export const OVERVIEW_TASKS_MAX = 5;
export const OVERVIEW_NOTES_MAX = 3;
export const OVERVIEW_REPORTS_MAX = 3;
/** Longest line of any text in the overview. */
export const OVERVIEW_LINE_MAX = 140;

const OPEN_SQL = OPEN_STATUSES.map((s) => `'${s}'`).join(",");

/** One masked line of at most OVERVIEW_LINE_MAX characters. */
export const shortLine = (s: string): string => {
  const t = maskText(s.replace(/\s+/g, " ").trim(), { prose: true }).text;
  return t.length > OVERVIEW_LINE_MAX ? `${t.slice(0, OVERVIEW_LINE_MAX - 1)}…` : t;
};

/** One project the host knows: from a manager record or a registered folder. */
export interface KnownProject { project: string; projectKey: string; cwd: string }

/** Every project on this host but Central's own: the managers' projects first, then the registered folders. One entry per folder, however it is spelled. */
export function knownProjects(list: readonly ManagerRecord[], folders: readonly string[]): KnownProject[] {
  const out = new Map<string, KnownProject>();
  const own = list.find((m) => m.central);
  const central = own?.projectKey;
  for (const m of list) if (!m.central && m.projectKey !== central && !out.has(m.projectKey)) out.set(m.projectKey, { project: basename(projectRootOf(m.cwd)), projectKey: m.projectKey, cwd: projectRootOf(m.cwd) });
  for (const f of folders) {
    const key = projectKeyOf(f);
    if (key === central || out.has(key)) continue;
    const cwd = projectRootOf(f);
    const listed = [...out.values(), ...(own ? [{ projectKey: own.projectKey, cwd: projectRootOf(own.cwd) }] : [])];
    // The disk is asked only about a key that differs in letter case alone.
    if (listed.some((p) => p.projectKey.toLowerCase() === key.toLowerCase() && sameFolder(p.cwd, cwd))) continue;
    out.set(key, { project: basename(cwd), projectKey: key, cwd });
  }
  return [...out.values()];
}

/** A project's manager: its pinned one, else the most recently active attended one. */
export function managerOf(list: readonly ManagerRecord[], projectKey: string): ManagerRecord | undefined {
  const own = list.filter((m) => m.projectKey === projectKey && !m.central && !m.unattended);
  const at = (m: ManagerRecord) => Date.parse(m.lastEventAt ?? m.createdAt) || 0;
  return own.find((m) => m.pinned) ?? own.sort((a, b) => at(b) - at(a))[0];
}

/** The brain headlines of `key`: pinned notes first, then the newest; [] when it has no brain. */
export function brainHeadlines(key: string): string[] {
  const view = readBrain(key);
  const items: BrainItem[] = BRAIN_SECTIONS.flatMap((s) => view.sections[s]);
  return items.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.at.localeCompare(a.at)).slice(0, OVERVIEW_NOTES_MAX).map((i) => i.text);
}

export interface OverviewDeps {
  list: () => ManagerRecord[];
  folders: () => string[];
  db: Database | null;
  /** The latest report lines of a project, newest first. */
  reports: (projectKey: string) => string[];
  /** Defaults to `brainHeadlines`. */
  notes?: (projectKey: string) => string[];
  log: (msg: string) => void;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Builds the overview. A project whose tasks or brain cannot be read still lists, with that part empty and a log line. */
export function centralOverview(d: OverviewDeps): CentralOverview {
  const list = d.list();
  let folders: string[] = [];
  try {
    folders = d.folders();
  } catch (err) {
    d.log(`central.overview: registered folders unreadable, listing managers only: ${msg(err)}`);
  }
  const counts = new Map<string, number>();
  if (d.db) for (const r of d.db.query<{ project: string; n: number }, []>(`SELECT project, COUNT(*) AS n FROM tasks WHERE status IN (${OPEN_SQL}) GROUP BY project`).all()) counts.set(r.project, r.n);
  /** The key the project's rows have: after a merge a registered folder may still be spelled the other way. */
  const boardKey = (p: KnownProject) => (d.db ? canonKey(d.db, p.projectKey, p.cwd) : p.projectKey);
  const openOf = (p: KnownProject) => counts.get(boardKey(p)) ?? 0;
  const lastAt = (p: KnownProject) => {
    const m = managerOf(list, p.projectKey);
    return m ? Date.parse(m.lastEventAt ?? m.createdAt) || 0 : 0;
  };
  const all = knownProjects(list, folders).sort((a, b) => lastAt(b) - lastAt(a) || openOf(b) - openOf(a));
  const notesOf = d.notes ?? brainHeadlines;
  const projects = all.slice(0, OVERVIEW_PROJECTS_MAX).map((p): CentralProject => {
    const m = managerOf(list, p.projectKey);
    const topTasks = d.db
      ? d.db.query<{ id: number; title: string; status: string }, [string]>(`SELECT id, title, status FROM tasks WHERE project = ? AND status IN (${OPEN_SQL})
          ORDER BY priority ASC, updated_at DESC LIMIT ${OVERVIEW_TASKS_MAX}`).all(boardKey(p)).map((t) => shortLine(`${taskRef(t.id)} [${t.status}] ${t.title}`))
      : [];
    let notes: string[] = [];
    try {
      notes = notesOf(p.projectKey).slice(0, OVERVIEW_NOTES_MAX).map(shortLine);
    } catch (err) {
      d.log(`central.overview: brain of ${p.projectKey} unreadable: ${msg(err)}`);
    }
    return {
      project: shortLine(p.project), projectKey: p.projectKey, cwd: p.cwd,
      manager: m ? { id: m.id, label: shortLine(m.label ?? m.name ?? p.project), status: m.status, lastActivity: m.lastEventAt ?? m.createdAt } : null,
      openTasks: openOf(p), topTasks, reports: d.reports(p.projectKey).slice(0, OVERVIEW_REPORTS_MAX).map(shortLine), notes,
    };
  });
  return { projects, more: Math.max(0, all.length - projects.length) };
}

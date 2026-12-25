import { useEffect, useState } from "react";
import { titleFirst } from "../../tasks/search.match.ts";
import { TASKS_PAGE_MAX } from "../../tasks/tasks.types.ts";
import { getInbox, type InboxRow } from "./feedback.client.ts";
import { listNotes } from "./notes.client.ts";
import { fetchTask, fetchTasks, whyFailed } from "./tasks.client.ts";
import { cleanTitle, fbInsert, fbQuery, filterFb } from "./workspace.feedback.pick.ts";
import { SEARCH_DEBOUNCE_MS } from "./workspace.files.search.ts";
import { words } from "../../lang/lang.ts";

// The `#` menu of the message box: tasks and requests of the open project, notes and feedback reports. A pick puts in words, never an
// order: the title goes along because a manager has no command that reads a task by its number (tasks_close, request_file and a brief's
// `task: T-n` do take the number). A note opens with app_read notes.get <id>, a report with `claude-manager feedback show <id>`.

export type Ref = { kind: "task"; id: number; title: string } | { kind: "note"; id: string; title: string } | { kind: "report"; row: InboxRow };
export const refKey = (r: Ref): string => `${r.kind}:${r.kind === "report" ? r.row.id : r.id}`;

/** Most rows of one kind the menu lists. */
export const REF_MAX = 5;
/** How long the reports are kept before they are read again. */
const REPORTS_CACHE_MS = 60_000;
const SAY = words(
  {
    untitled: "Untitled", searching: "Searching…", nothing: "Nothing by that name", noReports: "No reports yet", none: "No tasks, notes or reports yet",
    source: { tasks: "tasks", notes: "notes", reports: "reports" } as Record<string, string>, unread: (what: string[]) => `Couldn't read the ${what.join(" and the ")}.`,
  },
  {
    untitled: "Tanpa judul", searching: "Mencari…", nothing: "Tidak ada dengan nama itu", noReports: "Belum ada laporan", none: "Belum ada tugas, catatan, atau laporan",
    source: { tasks: "tugas", notes: "catatan", reports: "laporan" }, unread: (what) => `Tidak bisa membaca ${what.join(" dan ")}.`,
  },
);

/** What is typed after a `#` that ends the box and starts a word; `reports`: `#fb`, which lists reports only. Null: closed. */
export interface RefQuery { q: string; reports: boolean }
const REF_WORD = /(^|\s)#([\p{L}\p{N}._-]*)$/u;
export function refQuery(text: string, withReports: boolean): RefQuery | null {
  const fb = withReports ? fbQuery(text) : null;
  if (fb !== null) return { q: fb, reports: true };
  const m = REF_WORD.exec(text);
  return m ? { q: m[2]!, reports: false } : null;
}

const taskNumber = (q: string): number | null => { const m = /^(?:t-)?(\d{1,9})$/i.exec(q); return m ? Number(m[1]) : null; };

/** The words a pick puts in: the number or id a manager can use, with the title so it can be read. */
export function refInsert(r: Ref): string {
  if (r.kind === "report") return fbInsert(r.row);
  return r.kind === "task" ? `#T-${r.id} (${cleanTitle(r.title)}) ` : `note "${cleanTitle(r.title).replace(/"/g, "'")}" (id ${r.id}) `;
}
/** The box's text after a pick: the trailing `#…` word is replaced. */
export const withRef = (text: string, r: Ref): string => text.replace(REF_WORD, (_, lead: string) => `${lead}${refInsert(r)}`);

/** The reports that fit: by number, or by a word of the title; this chat's manager first. */
export function reportRefs(rows: readonly InboxRow[], { q, reports }: RefQuery, managerId?: string): Ref[] {
  const lower = q.toLowerCase();
  const hit = reports || /^\d*$/.test(q) ? filterFb(rows, q, managerId) : filterFb(rows.filter((r) => r.title.toLowerCase().includes(lower)), "", managerId);
  return (reports ? hit : hit.slice(0, REF_MAX)).map((row) => ({ kind: "report", row }));
}

export interface Found { items: Ref[]; failed: string[] }

/** The project's tasks that fit: a number finds that task, words search (title matches first), nothing gives the newest. */
async function findTasks(project: string, q: string): Promise<Ref[]> {
  const n = taskNumber(q);
  // A search reads a whole page, so newer matches in a body cannot push a title match out of the menu.
  const page = await fetchTasks({ project, q: n === null ? q || undefined : undefined, limit: n !== null ? 1 : q ? TASKS_PAGE_MAX : REF_MAX });
  if (n === null) return titleFirst(q, page.items).slice(0, REF_MAX).map((t) => ({ kind: "task", id: t.id, title: t.title }));
  const own = page.items[0]?.project;
  if (!own) return []; // the project has no tasks
  const found = await fetchTask(n).catch((e: unknown) => { if ((e as { status?: number }).status === 404) return null; throw e; });
  // A manager can only use the numbers of its own project.
  return found && found.task.project === own ? [{ kind: "task", id: n, title: found.task.title }] : [];
}
const findNotes = async (q: string): Promise<Ref[]> =>
  (await listNotes({ q: q || undefined, limit: REF_MAX })).items.map((n) => ({ kind: "note", id: n.id, title: n.title || n.excerpt || SAY().untitled }));

/** Tasks, then notes; a kind that cannot be read is named in `failed` and the other still shows. */
export async function findRefs(project: string | undefined, q: string): Promise<Found> {
  const sources = [...(project ? [["tasks", findTasks(project, q)] as const] : []), ["notes", findNotes(q)] as const];
  const got = await Promise.allSettled(sources.map(([, p]) => p));
  const failed = got.flatMap((g, i) => {
    if (g.status === "fulfilled") return [];
    console.warn(`# menu: cannot read ${sources[i]![0]} for "${q}": ${whyFailed(g.reason)}`);
    return [sources[i]![0]];
  });
  return { items: got.flatMap((g) => (g.status === "fulfilled" ? g.value : [])), failed };
}

/** What the menu says when it lists nothing: never silence. */
export function refEmpty({ q, reports }: RefQuery, loading: boolean, failed: readonly string[]): string | undefined {
  if (loading) return SAY().searching;
  if (failed.length) return undefined; // the line about what could not be read says it
  if (q) return SAY().nothing;
  return reports ? SAY().noReports : SAY().none;
}
export const refFailed = (failed: readonly string[]): string | null => (failed.length ? SAY().unread(failed.map((f) => SAY().source[f] ?? f)) : null);

const fits = (r: Ref, q: string): boolean => r.kind !== "report" && `${r.kind === "task" ? `t-${r.id} ` : ""}${r.title}`.toLowerCase().includes(q.toLowerCase());

let reportsCache: { at: number; rows: InboxRow[] } | null = null;

export interface RefsState { items: Ref[]; loading: boolean; failed: string[] }
const NOTHING: Found & { q: string | null } = { q: null, items: [], failed: [] };

/** What the menu offers for `query`; reads only while it is open. While a new answer is on its way, the old rows that still fit stay. */
export function useRefs(query: RefQuery | null, project: string | undefined, withReports: boolean, managerId?: string): RefsState {
  const [found, setFound] = useState(NOTHING);
  const [reports, setReports] = useState<{ rows: InboxRow[]; state: "wait" | "ok" | "failed" }>({ rows: [], state: "wait" });
  const q = query && !query.reports ? query.q : null;
  useEffect(() => {
    if (q === null) { setFound(NOTHING); return; }
    let live = true;
    const t = setTimeout(() => void findRefs(project, q).then((r) => { if (live) setFound({ q, ...r }); }), q ? SEARCH_DEBOUNCE_MS : 0);
    return () => { live = false; clearTimeout(t); };
  }, [q, project]);
  const wanted = query !== null && withReports;
  useEffect(() => {
    if (!wanted) return;
    if (reportsCache && Date.now() - reportsCache.at < REPORTS_CACHE_MS) { setReports({ rows: reportsCache.rows, state: "ok" }); return; }
    const ctrl = new AbortController();
    getInbox("", ctrl.signal).then(
      (rows) => { reportsCache = { at: Date.now(), rows }; setReports({ rows, state: "ok" }); },
      (e: unknown) => {
        if (ctrl.signal.aborted) return;
        console.warn(`# menu: cannot read the reports: ${whyFailed(e)}`);
        setReports((s) => ({ ...s, state: "failed" }));
      },
    );
    return () => ctrl.abort();
  }, [wanted]);
  if (!query) return { items: [], loading: false, failed: [] };
  const old = q !== null && found.q !== q;
  return {
    items: [...(q === null ? [] : old ? found.items.filter((r) => fits(r, q)) : found.items), ...(withReports ? reportRefs(reports.rows, query, managerId) : [])],
    loading: old || (withReports && reports.state === "wait"),
    failed: [...(old || q === null ? [] : found.failed), ...(withReports && reports.state === "failed" ? ["reports"] : [])],
  };
}

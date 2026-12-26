// What the quick search finds beyond pages and settings: projects, chats (title and what was said), tasks, notes, documents, memory,
// reminders and the files of the open project, as palette rows. Each source is asked on its own: one that fails never hides the others.
import { useEffect, useMemo, useState } from "react";
import { AlarmClock, Brain, File, FileText, FolderGit2, ListTodo, MessageSquare, NotebookPen } from "lucide-react";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { SessionRow } from "../../server/dashboard.types.ts";
import { taskRef, type Task } from "../../tasks/tasks.types.ts";
import { hitHref, readingText, useChatSearch, type ChatHit } from "./chat.search.client.ts";
import { REOPEN_PARAM } from "./chat.reopen.ts";
import { copyText } from "./copy.text.ts";
import { chatName } from "./plain.names.ts";
import { documentHref, documentsReadingText, memoryCopyTexts, noteHint, noteHref, useMemorySearch, type MemoryHit } from "./memory.search.client.ts";
import type { VerbToast } from "./palette.verbs.ts";
import { hashHref, parseHash } from "./hash.route.ts";
import { listNotes } from "./notes.client.ts";
import { noteHeading } from "./notes.float.ts";
import { fuzzyScore, wordHit, wordsOf } from "./palette.match.ts";
import type { PaletteItem } from "./palette.sources.ts";
import { fetchReminders, fmtDueExact, type Reminder } from "./reminders.client.ts";
import { fetchTasks } from "./tasks.client.ts";
import { titleFirst } from "../../tasks/search.match.ts";
import { TASKS_PAGE_MAX } from "../../tasks/tasks.types.ts";
import { listRoots, type WorkspaceRoot } from "./workspace.client.ts";
import { useProjectSearch } from "./workspace.files.search.ts";
import { offeredFileOpener } from "./palette.actions.ts";
import { readNames } from "./workspace.recents.ts";
import { readLastRoot } from "./workspace.restore.ts";
import { rowTitle } from "./workspace.title.ts";

/** Shorter queries find half of everything. */
const MIN_CHARS = 2;
const DEBOUNCE_MS = 200;
const MAX = { chats: 6, titles: 4, tasks: 4, notes: 3, reminders: 3, files: 4, projects: 4, documents: 4, memory: 4 } as const;
const folderOf = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

export const projectRows = (roots: readonly WorkspaceRoot[], q: string): PaletteItem[] =>
  roots.filter((r) => r.name.toLowerCase().includes(q.trim().toLowerCase()) || wordHit(q, wordsOf(r.name)) === 2)
    .sort((a, b) => fuzzyScore(q, b.name) - fuzzyScore(q, a.name)).slice(0, MAX.projects).map((r): PaletteItem =>({ id: `pr:${r.id}`, group: "Projects", label: r.name, hint: r.path_display, href: hashHref("/workspace", { root: r.id }), icon: FolderGit2 }));

/** Chats whose title matches: his own names on this device, the open ones, then the recorded ones; each opens in the Workspace. */
export function titleRows(q: string, managers: readonly ManagerRow[], sessions: readonly SessionRow[], names: Readonly<Record<string, string>> = {}): PaletteItem[] {
  const needle = q.trim().toLowerCase();
  const row = (session: string, chat: string, label: string, root: string | null | undefined): PaletteItem =>
    ({ id: `s:${session}`, group: "Chats", label, hint: root ? folderOf(root) : undefined, href: hashHref("/workspace", { root: root ?? undefined, chat, ...REOPEN_PARAM }), icon: MessageSquare });
  const byId = new Map(managers.map((m) => [m.sessionId ?? m.id, m]));
  const out = new Map<string, PaletteItem>();
  if (needle) for (const [id, name] of Object.entries(names)) if (!byId.has(id) && name.toLowerCase().includes(needle)) out.set(id, row(id, id, name, sessions.find((s) => s.id === id)?.project_cwd));
  if (needle) for (const [id, m] of byId) { const t = rowTitle(m, m.name ?? m.title ?? ""); if (t.toLowerCase().includes(needle)) out.set(id, row(id, m.id, t, m.cwd)); }
  for (const s of sessions) if (!out.has(s.id)) { const m = byId.get(s.id); out.set(s.id, row(s.id, m?.id ?? s.id, names[s.id] ?? ((m && rowTitle(m, m.name ?? m.title ?? "")) || chatName(s.title, s.first_ts)), s.project_cwd)); }
  return [...out.values()].slice(0, MAX.titles);
}

export const hitRows = (hits: readonly ChatHit[], q: string, names: Readonly<Record<string, string>> = {}): PaletteItem[] =>
  hits.map((h) => ({ id: `c:${h.message}`, group: "Chats", label: names[h.session] ?? h.title, hint: `${h.project}${h.archived ? " · Archived" : ""}`, at: h.at, said: { line: h.line, marks: h.marks }, href: hitHref(h, q), icon: MessageSquare }));

const taskRows = (tasks: readonly Pick<Task, "id" | "title" | "status" | "cwd">[]): PaletteItem[] =>
  tasks.slice(0, MAX.tasks).map((t) => ({ id: `t:${t.id}`, group: "Tasks", label: t.title, hint: `${folderOf(t.cwd)} · ${t.status.replace("_", " ")}`, href: hashHref("/workspace", { view: "tasks", scope: "all", task: taskRef(t.id) }), icon: ListTodo }));

export const reminderRows = (list: readonly Reminder[], q: string): PaletteItem[] =>
  list.filter((r) => wordHit(q, wordsOf(r.text)) === 2).slice(0, MAX.reminders).map((r) => ({ id: `r:${r.id}`, group: "Reminders", label: r.text, hint: fmtDueExact(r.due), href: hashHref("/reminders", { q: r.id }), icon: AlarmClock }));

/** Documents and notes by any shared words; tasks are left to the Tasks rows, so none is listed twice. */
export function memoryRows(hits: readonly MemoryHit[], notify: (t: VerbToast) => void, copy: (text: string) => Promise<void> = copyText): PaletteItem[] {
  const t = memoryCopyTexts();
  const documents = hits.filter((h) => h.source === "document").slice(0, MAX.documents).map((h): PaletteItem => {
    const href = documentHref(h);
    const row: PaletteItem = { id: `md:${h.project}:${h.ref}`, group: "Documents", label: h.title || folderOf(h.ref), hint: `${h.projectName} · ${h.ref}`, said: { line: h.text, marks: [] }, href, icon: FileText };
    if (href) return row;
    return { ...row, hint: `${h.ref} · ${t.copy}`, run: () => void copy(h.ref).then(
      () => notify({ tone: "success", text: t.copied }),
      (e: unknown) => notify({ tone: "danger", text: `${t.notCopied} ${h.ref}: ${e instanceof Error ? e.message : String(e)}` }),
    ) };
  });
  const notes = hits.filter((h) => h.source === "owner" || h.source === "decision" || h.source === "note").slice(0, MAX.memory)
    .map((h): PaletteItem => ({ id: `mn:${h.project}:${h.ref}`, group: "Memory", label: h.text, hint: noteHint(h), href: noteHref(h), icon: Brain }));
  return [...documents, ...notes];
}

/** `reading`: what to say while something is still being read; "" when all is read. */
export interface PaletteFound { items: PaletteItem[]; busy: boolean; reading: string; failed: boolean }

/** Reads once while the palette is open; undefined until it is there, null when it failed. */
function useOnce<T>(read: () => Promise<T>): T | null | undefined {
  const [v, set] = useState<T | null>();
  useEffect(() => {
    let live = true;
    read().then((r) => { if (live) set(r); }, (e: unknown) => { if (live) { console.warn("quick search: a source failed to load", e); set(null); } });
    return () => { live = false; };
  }, []);
  return v;
}

/** Rows of a source that is asked per query. */
function useAsked(q: string, ask: (q: string) => Promise<PaletteItem[]>): { items: PaletteItem[]; failed: boolean } {
  const [got, set] = useState<{ q: string; items: PaletteItem[]; failed: boolean }>({ q: "", items: [], failed: false });
  useEffect(() => {
    if (!q) return;
    let live = true;
    const timer = setTimeout(() => ask(q).then(
      (items) => { if (live) set({ q, items, failed: false }); },
      (e: unknown) => { if (live) { console.warn("quick search: a source failed", e); set({ q, items: [], failed: true }); } },
    ), DEBOUNCE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);
  return q ? got : { items: [], failed: false };
}

export function usePaletteFound(query: string, managers: readonly ManagerRow[], sessions: readonly SessionRow[], notify: (t: VerbToast) => void): PaletteFound {
  const trimmed = query.trim();
  const q = trimmed.length >= MIN_CHARS ? trimmed : "";
  const names = useMemo(() => readNames(), []);
  const root = useMemo(() => parseHash(location.hash).params.get("root") ?? readLastRoot(), []);
  const said = useChatSearch(q, { limit: MAX.chats });
  const memory = useMemorySearch(q);
  const roots = useOnce(listRoots);
  const reminders = useOnce(() => fetchReminders("open").then((r) => r.items));
  const tasks = useAsked(q, (x) => fetchTasks({ q: x, docs: "hide", limit: TASKS_PAGE_MAX }).then((p) => taskRows(titleFirst(x, p.items))));
  const notes = useAsked(q, (x) => listNotes({ q: x, limit: MAX.notes }).then((p) => p.items.map((n): PaletteItem => ({ id: `n:${n.id}`, group: "Notes", label: n.title.trim() || n.excerpt?.split("\n")[0]?.trim() || noteHeading(""), hint: "Note", href: hashHref("/notes", { id: n.id }), icon: NotebookPen }))));
  const open = offeredFileOpener();
  const files = useProjectSearch(root ?? "", open && root ? q : "");
  const items = useMemo((): PaletteItem[] => (q ? [
    ...projectRows(roots ?? [], q), ...titleRows(q, managers, sessions, names), ...hitRows(said.hits, q, names), ...tasks.items, ...notes.items, ...memoryRows(memory.hits, notify), ...reminderRows(reminders ?? [], q),
    ...files.hits.filter((f) => f.kind === "file").slice(0, MAX.files).map((f): PaletteItem => ({ id: `f:${f.path}`, group: "Files", label: folderOf(f.path), hint: f.path.split("/").slice(0, -1).join("/"), href: "", icon: File, run: () => open?.(f.path) })),
  ] : titleRows("", managers, sessions, names)), [q, roots, managers, sessions, names, said, tasks.items, notes.items, memory.hits, notify, reminders, files.hits, open]);
  const reading = said.reading ? readingText() : memory.reading ? documentsReadingText() : "";
  return { items, busy: said.busy || memory.busy, reading, failed: said.failed || memory.failed || tasks.failed || notes.failed || roots === null || reminders === null || (!!q && !!files.error) };
}

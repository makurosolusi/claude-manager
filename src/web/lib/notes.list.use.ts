// The list of notes for a set of filters, read again after a change (`version`), and what this browser remembers of its groups.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import { NOTES_PAGE_MAX, type NoteFacets, type NoteMeta } from "../../notes/notes.types.ts";
import type { BrainListRow } from "../../brain/brain.types.ts";
import { getJson } from "./api.client.ts";
import { useHeld } from "./held.use.ts";
import { HOST_DOWN_SAY } from "./host.down.ts";
import { listNotes } from "./notes.client.ts";
import { GROUP_BYS, kindOf, learnProjectNames, projectOf, type GroupBy, type NoteFilter } from "./notes.view.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { useRecorder } from "./rec.browser.ts";
import { listRoots, type WorkspaceRoot } from "./workspace.client.ts";
import { FilesError, whyFailed } from "./workspace.files.ts";

/** Pause after the last key before the search is sent. */
export const SEARCH_DELAY_MS = 250;
/** How often the list is read while a recording becomes text, or while the host does not answer. */
const BUSY_POLL_MS = 10_000;
const BUSY: ReadonlySet<string> = new Set(["recording", "paused", "writing", "summarising"]);

/** `authors`: the writers of the scope's notes; `facets`: the counts for the filters (missing on an older host). */
export interface NotesListState { items: NoteMeta[]; total: number; loading: boolean; error: string | null; /** `error` is that the host is stopped: the list offers to start it. */ hostDown?: boolean; authors: string[]; facets?: NoteFacets; /** The project these items were read for ("" = all); `trash:` before it for the trash. */ answered?: string }

const isStopped = (e: unknown): boolean => e instanceof FilesError && e.code === "host-down";

/** The message for a failed read. With a list on screen it stays, and the message says it may be old. */
export function listError(e: unknown, hasList: boolean): string {
  if (isStopped(e)) return hasList ? SAY().stopped : HOST_DOWN_SAY().cannotLoad;
  if (!(e instanceof FilesError) || e.status !== 0) return whyFailed(e);
  return hasList ? SAY().stale : SAY().retrying;
}
const SAY = words(
  { stopped: "The app's background service is stopped, so this list may be out of date.", stale: "Can't connect to the app, so this list may be out of date. Trying again…", retrying: "Can't connect to the app. Trying again…" },
  { stopped: "Layanan latar aplikasi sedang berhenti, jadi list ini mungkin sudah lama.", stale: "Tidak bisa terhubung ke aplikasi, jadi list ini mungkin sudah lama. Mencoba lagi…", retrying: "Tidak bisa terhubung ke aplikasi. Mencoba lagi…" },
);

/** One answered list as it is held between visits (`page:notes?…`). */
type Listed = Pick<NotesListState, "items" | "total" | "authors" | "facets" | "answered">;
const NOTHING: Listed = { items: [], total: 0, authors: [] };

/** Notes (or the trash, with `trashed`) that pass `filter`; `version` changes whenever the page changed something the list shows. */
export function useNotesList(filter: NoteFilter, trashed: boolean, version: number): NotesListState & { reload: () => void } {
  const [failed, setFailed] = useState<{ cause: unknown } | null>(null);
  const [tick, setTick] = useState(0);
  const { phase } = useRecorder();
  const project = projectOf(filter.scope);
  const { kind, tag, by, author } = filter;
  const q = filter.q.trim();
  const { data, hold } = useHeld<Listed>(`page:notes?${JSON.stringify([project ?? null, q, tag, by, author, kind, trashed])}`);
  // Other filters that were never read keep the list on screen until their answer is in.
  const shown = useRef<Listed>(undefined);
  if (data) shown.current = data;
  const listed = shown.current;
  useEffect(() => {
    let alive = true;
    listNotes({ project, q: q || undefined, tag: tag ?? undefined, by: by ?? undefined, author: author ?? undefined, kind: kind ?? undefined, trashed, limit: NOTES_PAGE_MAX }).then(
      (p) => {
        if (!alive) return;
        // A host from before kinds ignores `kind` and sends no facets: then it is filtered here.
        const ownKind = !!kind && !p.facets && !trashed;
        const items = ownKind ? p.items.filter((n) => kindOf(n) === kind) : p.items;
        hold({ items, total: ownKind ? items.length : p.total, authors: p.authors ?? [], facets: p.facets, answered: `${trashed ? "trash:" : ""}${project ?? ""}` });
        setFailed(null);
      },
      (cause: unknown) => alive && setFailed({ cause }),
    );
    return () => { alive = false; };
  }, [project, q, tag, by, author, kind, trashed, version, tick, phase, hold]);
  const again = !!failed || (listed ?? NOTHING).items.some((n) => n.recording && BUSY.has(n.recording.state));
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => (again ? startVisiblePoll(reload, BUSY_POLL_MS) : undefined), [again, reload]);
  return {
    ...(listed ?? NOTHING),
    loading: !listed && !failed,
    error: failed ? listError(failed.cause, !!listed?.items.length) : null,
    hostDown: failed ? isStopped(failed.cause) : undefined,
    reload,
  };
}

/** The project folders the page knows, for the names of projects; none when they can't be read. Also learns the names Memory uses. */
export function useNoteRoots(): WorkspaceRoot[] {
  const { data, hold } = useHeld<WorkspaceRoot[]>("page:notes.roots");
  const [named, setNamed] = useState(0);
  useEffect(() => {
    const unavailable = (e: unknown) => console.debug(`project names for notes unavailable: ${whyFailed(e)}`);
    listRoots().then(hold, unavailable);
    getJson<{ items: BrainListRow[] }>("/api/brain").then((r) => { learnProjectNames(r.items); setNamed((n) => n + 1); }, unavailable);
  }, [hold]);
  // A new array, so what was named before the answer is named again.
  return useMemo(() => [...(data ?? [])], [data, named]);
}

const GROUPS_KEY = "cm.notes.groups";
/** What the browser remembers: how the list is grouped, and the closed groups as `<by>:<key>`. */
export interface GroupPref { by: GroupBy; closed: string[] }
/** Closed groups remembered at most; the oldest are forgotten (old months, deleted tags). */
const CLOSED_MAX = 100;
type Store = Pick<Storage, "getItem" | "setItem">;
const browserStore = (): Store | null => { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } }; // storage blocked: nothing is remembered

export function readGroups(store: Store | null = browserStore()): GroupPref {
  try {
    const v = JSON.parse(store?.getItem(GROUPS_KEY) ?? "{}") as { by?: unknown; closed?: unknown };
    return { by: GROUP_BYS.find((b) => b === v.by) ?? "date", closed: Array.isArray(v.closed) ? v.closed.filter((k): k is string => typeof k === "string") : [] };
  } catch (e) {
    console.debug(`saved note groups unreadable: ${whyFailed(e)}`);
    return { by: "date", closed: [] };
  }
}
export function writeGroups(pref: GroupPref, store: Store | null = browserStore()): void {
  try { store?.setItem(GROUPS_KEY, JSON.stringify(pref)); } catch (e) { console.debug(`note groups not saved: ${whyFailed(e)}`); }
}
/** `pref` with one group of the current grouping opened or closed. */
export function toggleGroup(pref: GroupPref, key: string): GroupPref {
  const id = `${pref.by}:${key}`;
  return { ...pref, closed: pref.closed.includes(id) ? pref.closed.filter((k) => k !== id) : [...pref.closed, id].slice(-CLOSED_MAX) };
}

export interface NoteGrouping { by: GroupBy; setBy: (by: GroupBy) => void; isClosed: (key: string) => boolean; toggle: (key: string) => void }
export function useNoteGrouping(): NoteGrouping {
  const [pref, setPref] = useState(readGroups);
  const save = useCallback((next: GroupPref) => { setPref(next); writeGroups(next); }, []);
  return { by: pref.by, setBy: (by) => save({ ...pref, by }), isClosed: (key) => pref.closed.includes(`${pref.by}:${key}`), toggle: (key) => save(toggleGroup(pref, key)) };
}

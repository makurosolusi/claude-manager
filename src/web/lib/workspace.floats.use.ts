// Hooks of the Workspace floating panels: open state shared between Notes, Reminders and Jobs, and the trigger badges (polled).
import { useCallback, useEffect, useRef, useState } from "react";
import { NOTES_PAGE_MAX, type NoteMeta } from "../../notes/notes.types.ts";
import type { JobListResponse, JobView } from "../../server/jobs.types.ts";
import type { JobRun } from "../../jobs/job.types.ts";
import { useApi } from "./api.client.ts";
import { JOBS_PATH } from "./jobs.client.ts";
import { inOwnKeys } from "./notes.float.ts";
import { listNotes } from "./notes.client.ts";
import { useNeeds } from "./needs.store.ts";
import { useNow } from "./now.ts";
import { usePeopleChat } from "./people.use.ts";
import { REMINDERS_PATH, type ReminderList } from "./reminders.client.ts";
import { clockAt } from "./workspace.dock.read.ts";
import { BADGE_POLL_MS, changedSince, FLOAT_AWAY_EVENT, FLOAT_STATE_EVENT, FLOAT_TOGGLE_EVENT, isAltShift, jobsBadge, jobsInOrder, markSeen, readSeen, SEEN_KEY, type FloatDetail, type FloatName, type FloatState } from "./workspace.floats.ts";

/** Asks panel `name` to toggle (the phone menu). */
export const toggleFloat = (name: FloatName): void => void window.dispatchEvent(new CustomEvent<FloatDetail>(FLOAT_TOGGLE_EVENT, { detail: { name } }));

/** The window parts `holdBack` uses (tests pass their own). */
export type BackWindow = Pick<Window, "addEventListener" | "removeEventListener"> & { history: Pick<History, "state" | "pushState" | "back"> };
/** Marks the history entry a full-screen panel adds; it keeps the address, so the page below never moves. */
const SHEET_ENTRY = "sheet";
const onSheetEntry = (win: BackWindow): boolean => (win.history.state as Record<string, unknown> | null)?.[SHEET_ENTRY] === true;
/** The panel that owns the entry now: a panel opened over another takes it over instead of adding a second one. */
let holder: symbol | null = null;

/**
 * While a panel covers the screen, Back closes it (`close`) instead of leaving the chat below. Returns the release for when the
 * panel closes another way: its entry goes too, so the next Back is the chat's again.
 * ponytail: after a link inside the panel the entry stays behind, one extra Back on the way home.
 */
export function holdBack(close: () => void, win: BackWindow = window): () => void {
  const me = Symbol("sheet");
  holder = me;
  if (!onSheetEntry(win)) win.history.pushState({ ...(win.history.state as object | null), [SHEET_ENTRY]: true }, "");
  const onPop = () => { if (holder === me && !onSheetEntry(win)) { holder = null; close(); } };
  win.addEventListener("popstate", onPop);
  return () => {
    win.removeEventListener("popstate", onPop);
    if (holder !== me) return; // closed by Back, or another panel took over
    holder = null;
    // A moment later: a panel opening in the same step takes the entry over.
    setTimeout(() => { if (holder === null && onSheetEntry(win)) win.history.back(); });
  };
}

/** The panels already said to be put away on this page: once each is enough. */
const saidAway = new Set<FloatName>();
/** Tells the panel that took the place of `name`, the first time only. */
export function sayPutAway(name: FloatName, win: Pick<Window, "dispatchEvent"> = window, said: Set<FloatName> = saidAway): void {
  if (said.has(name)) return;
  said.add(name);
  win.dispatchEvent(new CustomEvent<FloatDetail>(FLOAT_AWAY_EVENT, { detail: { name } }));
}

/** How long a panel says that another one was put away. */
const AWAY_NOTE_MS = 10_000;
/** The panel that was just put away for this one, for a moment; `clear` takes the line away. */
export function usePutAway(): { away: FloatName | null; clear: () => void } {
  const [away, setAway] = useState<FloatName | null>(null);
  const clear = useCallback(() => setAway(null), []);
  useEffect(() => {
    const on = (e: Event) => setAway((e as CustomEvent<FloatDetail>).detail.name);
    window.addEventListener(FLOAT_AWAY_EVENT, on);
    return () => window.removeEventListener(FLOAT_AWAY_EVENT, on);
  }, []);
  useEffect(() => {
    if (!away) return;
    const t = setTimeout(clear, AWAY_NOTE_MS);
    return () => clearTimeout(t);
  }, [away, clear]);
  return { away, clear };
}

/** Keeps one panel open at a time: says when `name` opens or closes, closes it when another opens, and toggles it on a FLOAT_TOGGLE_EVENT. */
export function useFloatPeers(name: FloatName, open: boolean, setOpen: (f: (o: boolean) => boolean) => void): void {
  const shown = useRef(open);
  shown.current = open;
  useEffect(() => {
    window.dispatchEvent(new CustomEvent<FloatState>(FLOAT_STATE_EVENT, { detail: { name, open } }));
  }, [open, name]);
  useEffect(() => {
    const state = (e: Event) => {
      const d = (e as CustomEvent<FloatState>).detail;
      if (!d?.open || d.name === name) return;
      if (shown.current) sayPutAway(name);
      setOpen(() => false);
    };
    const toggle = (e: Event) => { if ((e as CustomEvent<FloatDetail>).detail?.name === name) setOpen((o) => !o); };
    window.addEventListener(FLOAT_STATE_EVENT, state);
    window.addEventListener(FLOAT_TOGGLE_EVENT, toggle);
    return () => { window.removeEventListener(FLOAT_STATE_EVENT, state); window.removeEventListener(FLOAT_TOGGLE_EVENT, toggle); };
  }, [name, setOpen]);
}

/** Which panel is open now (from FLOAT_STATE_EVENT), or null. */
export function useOpenFloat(): FloatName | null {
  const [open, setOpen] = useState<FloatName | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<FloatState>).detail;
      if (d) setOpen((cur) => (d.open ? d.name : cur === d.name ? null : cur));
    };
    window.addEventListener(FLOAT_STATE_EVENT, on);
    return () => window.removeEventListener(FLOAT_STATE_EVENT, on);
  }, []);
  return open;
}

/** Open state of a Chat, Reminders or Jobs panel: the trigger, Alt+Shift+`letter` and the phone menu toggle it; closing gives focus back to the trigger. */
export function useFloatOpen(name: FloatName, letter: string, triggerId: string) {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((o) => !o), []);
  const close = useCallback(() => { setOpen(false); document.getElementById(triggerId)?.focus(); }, [triggerId]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (isAltShift(e, letter) && !inOwnKeys(e.target)) { e.preventDefault(); toggle(); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [letter, toggle]);
  useFloatPeers(name, open, setOpen);
  return { open, setOpen, toggle, close };
}

/** "Last looked at" for a panel: moves to now when the panel opens and again when it closes; a page load with the panel closed leaves it alone. */
export function useSeen(key: string, open: boolean): number {
  const [seen, setSeen] = useState(() => readSeen(key, Date.now()));
  const wasOpen = useRef(open);
  useEffect(() => {
    const was = wasOpen.current;
    wasOpen.current = open;
    if (!open && !was) return;
    const now = Date.now();
    markSeen(key, now);
    setSeen(now);
  }, [key, open]);
  return seen;
}

/** The newest run of each job, as the job list itself carries it (one request for all of them). */
export const lastRunOf = (jobs: readonly JobView[]) => (id: string): JobRun | undefined => jobs.find((j) => j.id === id)?.lastRun;

/**
 * The jobs of the panel and the newest run of each, read again when `tick` changes. A failed read keeps the last ones and
 * sets `staleAt`: the time of day they were read ("" when nothing was ever read, undefined while reads work). `on` false reads nothing.
 */
export function useJobsWithRuns(tick: number, on = true) {
  const list = useApi<JobListResponse>(on ? JOBS_PATH : null, {}, tick);
  const jobs = jobsInOrder(list.data?.items ?? []);
  const staleAt = !list.error ? undefined : list.okAt ? clockAt(list.okAt) : "";
  return { jobs, lastRun: lastRunOf(jobs), loading: list.loading, error: list.error, okAt: list.okAt, staleAt };
}
export type JobsData = ReturnType<typeof useJobsWithRuns>;

export interface FloatBadges {
  /** Unread messages of people. */
  chat: number;
  /** Notes changed since the owner last opened Notes. */
  notes: number;
  /** Open reminders whose time has come. */
  due: number;
  /** Open (and snoozed) reminders, due or not. */
  open: number;
  /** Jobs with a run going now, and a run that failed since the owner last opened Jobs. */
  jobs: { running: number; failed: boolean };
}

/** The notes the Notes trigger counts, read with the page's token (`listNotes`) every `tick`; a failed read keeps the last list and the next tick retries. */
function useNotesRead(tick: number): NoteMeta[] {
  const [notes, setNotes] = useState<NoteMeta[]>([]);
  useEffect(() => {
    let alive = true;
    listNotes({ limit: NOTES_PAGE_MAX }).then((p) => { if (alive) setNotes(p.items); }, () => undefined);
    return () => { alive = false; };
  }, [tick]);
  return notes;
}

/**
 * Everything the three triggers show, read once for the desktop buttons and the phone menu: every BADGE_POLL_MS while the page
 * is visible, and again after `version` changes (a write in a panel). Also returns the jobs, which the Jobs panel lists.
 */
export function useFloatBadges(version: number): { badges: FloatBadges; jobs: JobsData; tick: number } {
  const tick = useNow(BADGE_POLL_MS) + version;
  const open = useOpenFloat();
  const notesSeen = useSeen(SEEN_KEY.notes, open === "notes");
  const jobsSeen = useSeen(SEEN_KEY.jobs, open === "jobs");
  const notes = useNotesRead(tick);
  const reminders = useApi<ReminderList>(REMINDERS_PATH, { limit: 1 }, tick).data;
  const jobs = useJobsWithRuns(tick);
  const chat = usePeopleChat().unread;
  const waits = useNeeds().view?.items.some((i) => i.kind === "job") ?? false;
  const jb = jobsBadge(jobs.jobs.map((j) => jobs.lastRun(j.id)), jobsSeen, waits);
  return {
    badges: { chat, notes: open === "notes" ? 0 : changedSince(notes, notesSeen), due: reminders?.due ?? 0, open: reminders?.counts.open ?? 0, jobs: open === "jobs" ? { running: jb.running, failed: false } : jb },
    jobs, tick,
  };
}

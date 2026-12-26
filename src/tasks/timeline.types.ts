import type { ProjectPlace, RequestState } from "./requests.types.ts";
import type { TaskStatus } from "./tasks.types.ts";

/** Longest stretch one read covers. */
export const TIMELINE_DAYS_MAX = 1100;
/** Rows of one page. */
export const TIMELINE_PAGE = 100;
/** Open rows the first page holds at most, so the parts of open work can be counted from it. */
export const TIMELINE_OPEN_MAX = 500;
/** The rows one read may be narrowed to. */
export const TIMELINE_FILTERS = ["open", "done", "cancelled"] as const;
export type TimelineFilter = (typeof TIMELINE_FILTERS)[number];
/** Steps sent under one row; `moreSteps` says how many were left out. */
export const TIMELINE_STEPS_MAX = 20;

/** Requests: what the owner asked for, with the steps under each. Tasks: every top-level task. */
export type TimelineKind = "requests" | "tasks";
/** `unknown`: the record does not say what the state was then; it is shown as unknown, never guessed. */
export type TimelineState = RequestState | "unknown";

/** One stretch in one state; times in epoch ms, `to` null = until now. Pieces are in time order and do not overlap. */
export interface TimelinePiece { from: number; to: number | null; state: TimelineState }
/** A moment on the bar. */
export interface TimelineMark { at: number; kind: "sent_back" | "put_off" | "decision" | "finished" | "cancelled" }

export interface TimelineBar {
  id: number;
  title: string;
  /** The state now, the same word as on its card. */
  state: TimelineState;
  status: TaskStatus;
  askedAt: number;
  closedAt: number | null;
  /** Whole life, not cut to the range that was asked for. */
  pieces: TimelinePiece[];
  marks: TimelineMark[];
  /** Closed with a labelled-unverified report. */
  unverified?: true;
  /** Done and double-checked. */
  checked?: true;
  /** Finished steps of those not cancelled; absent without steps. An older host omits it. */
  progress?: { done: number; total: number };
  /** The role that works or last worked on it; absent when none is recorded. */
  who?: { role: string };
  /** Ids of the tasks it was told to wait for, cancelled ones left out; absent without any. An older host omits it. */
  waitsFor?: number[];
  /** Those of `waitsFor` it still waits for: absent once it is closed or they are done. Words say only these. */
  waitingOn?: number[];
  /** Only on an owner request in review: whether it is his to check. Absent from an older host. */
  yourCheck?: boolean;
}
/** `chatOpen` is set only while the chat of `managerId` still exists. */
export interface TimelineRow extends TimelineBar { managerId: string | null; chatOpen?: true; steps: TimelineBar[]; moreSteps: number }

export interface TimelinePage {
  place: ProjectPlace;
  /** Open ones first, then newest first. */
  rows: TimelineRow[];
  /** Cursor of the next page, or null. */
  next: string | null;
  /** When this project's history begins; before it nothing is known. */
  knownFrom: number | null;
  /** Every row of this project, kind and range, whatever the picked state and the cursor are. */
  counts: Record<TimelineFilter, number>;
  /** With `q` only: how many rows match, over all pages. Absent from a host that ignored `q`. */
  matched?: number;
}
/** One project in the all-projects view, counted over the range that was asked for; `open` is still open now, of what existed in it. */
export interface TimelineProject { place: ProjectPlace; asked: number; finished: number; open: number }

import type { ProjectPlace, RequestState } from "./requests.types.ts";
import type { TaskStatus } from "./tasks.types.ts";

/** Longest stretch one read covers. */
export const TIMELINE_DAYS_MAX = 92;
/** Rows of one page. */
export const TIMELINE_PAGE = 100;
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
}
/** One project in the all-projects view, counted over the range that was asked for; `open` is as of now. */
export interface TimelineProject { place: ProjectPlace; asked: number; finished: number; open: number }

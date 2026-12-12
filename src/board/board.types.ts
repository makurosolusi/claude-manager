// The Work board's shapes (workboard-spec §1, re-based on tasks by tasks-plan §12). Types and constants only, no node imports.

export type StepState = "done" | "doing" | "next" | "blocked";

/** One checklist row: a task of this manager. `id` = `T-<task id>`; `owner` = assignee name, else role; `why` = the task's why. */
export interface Step {
  id: string;
  text: string;
  state: StepState;
  owner?: string;
  why?: string;
}

/** Something running now: the manager itself, a worker or a background shell. `task` = "T-n title" for a worker with a task run. */
export interface NowRow {
  kind: "manager" | "worker" | "shell";
  who: string;
  task: string;
  elapsedMin?: number;
  expectedMin?: number;
  last: string;
  alert?: string;
  stalled: boolean;
}

export type DebtKind = "unverified" | "unpushed" | "unreleased" | "skipped" | "todo" | "question";

/** One open debt; `text` ≤ BOARD_LINE_MAX characters. */
export interface Debt {
  kind: DebtKind;
  text: string;
  ref?: string;
}

/** The closing card. Invariant: `done` state ⇒ no debt and nothing open. */
export interface Card {
  at: string;
  state: "done" | "done-debt" | "open";
  done: string[];
  debt: Debt[];
  next: string[];
}

export interface Board {
  managerId: string;
  at: string;
  now: NowRow[];
  steps: Step[];
  debt: Debt[];
  card: Card | null;
}

/** The one-line summary the `list` verb carries; `line` ≤ BOARD_LINE_MAX characters, no newline. */
export interface BoardSummary {
  line: string;
  step: string | null;
  done: number;
  total: number;
  stalled: boolean;
  debt: number;
  card: Card["state"] | null;
}

/** Longest summary line and debt text. */
export const BOARD_LINE_MAX = 120;
export const GIT_CACHE_MS = 60_000;
export const GIT_CMD_TIMEOUT_MS = 2_000;
export const BOARD_CLOSE_TIMEOUT_MS = 1_500;
export const CARD_NEXT_MAX = 3;
export const OVERVIEW_REFRESH_MS = 60_000;

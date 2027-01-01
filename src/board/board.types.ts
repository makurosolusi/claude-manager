// The Work board's shapes (workboard-spec §1, re-based on tasks by tasks-plan §12). Types and constants only, no node imports.

import type { TaskStatus } from "../tasks/tasks.types.ts";
import type { Journey, MessageFate } from "./journey.types.ts";
import type { RequestCard } from "./request.card.types.ts";
import type { WorkView } from "./work.state.ts";

export type StepState = "done" | "doing" | "review" | "next" | "blocked";

/** Where a task comes from: the owner's request itself, a piece of one, a plan or research file, the project notes, or the manager. */
export type StepFrom =
  | { kind: "own" }
  | { kind: "request"; id: number; title: string }
  | { kind: "plan"; title: string }
  | { kind: "notes" }
  | { kind: "manager" };

/** One checklist row:a task of this manager. `id` = `T-<task id>`; `owner` = assignee name, else role; `why` = the task's why. */
export interface Step {
  id: string;
  text: string;
  state: StepState;
  owner?: string;
  why?: string;
  /** Parked on the owner and nobody on it: it waits on him, whatever `state` says. */
  parked?: true;
  /** A finished request that is his to check (requests.host.ts decides; `board` verb only). */
  yourCheck?: true;
  /** In review with the owner's answer still open (`board` verb only). */
  waitsOnYou?: true;
  /** `movedAt`: its last run start or end, status change or decision, at least `createdAt`. Both absent from an older host. */
  createdAt?: number;
  movedAt?: number;
  /** Absent from an older host, or when unreadable. */
  from?: StepFrom;
}

/** Something running now: the manager itself, a worker or a background shell. `task` = "T-n title" for a worker with a task run. */
export interface NowRow {
  kind: "manager" | "worker" | "shell";
  who: string;
  task: string;
  elapsedMin?: number;
  expectedMin?: number;
  last: string;
  /** A shell row: the shell's task id, which names its ShellInfo (two runs of one command are two shells). */
  taskId?: string;
  alert?: string;
  stalled: boolean;
}

export type DebtKind = "unverified" | "unpushed" | "unreleased" | "skipped" | "todo" | "question";

/**
 * Structured facts of an unverified worker report, so the web renders a sentence and chips instead of the raw label.
 * `who` = the worker's role, `model` = its model family, `verified`/`claims` = verified claims of all checked,
 * `task` = the linked task's title, `issue` = the first contradicted or untraced claim in plain words. Never ids.
 */
export interface VerifyFacts {
  who: string;
  model: string;
  risk: "high" | "low";
  reasons: string[];
  verified: number;
  claims: number;
  task?: string;
  issue?: string;
}

/** One open debt; `text` ≤ BOARD_LINE_MAX characters. `verify` = the report's facts on an unverified-report debt. */
export interface Debt {
  kind: DebtKind;
  text: string;
  ref?: string;
  verify?: VerifyFacts;
}

export type OpenStep = Pick<Step, "id" | "text">;

/** The closing card. Invariant: `done` state ⇒ no debt and nothing open. `done` may be empty (the web then shows the turn summary). */
export interface Card {
  at: string;
  state: "done" | "done-debt" | "open";
  done: string[];
  /** Only debt the owner must clear (questions); shown in his chat. */
  debt: Debt[];
  /** The rest of the turn's debt (unverified, skipped...): never in the owner's chat, carried on the board until the next card. */
  internalDebt?: Debt[];
  next: string[];
  /** Live next tasks beyond the CARD_NEXT_MAX shown in `next` ("Show more (N)"); absent when none. */
  nextMore?: number;
  /** Unfinished steps plus running workers and shells: the N of "Still open: N". */
  open: number;
  /** What `open` means: steps to come, to check and stuck, in board order. What runs now or is parked on the owner is in none of them. Absent on a card of an older host. */
  openBy?: { next: OpenStep[]; check: OpenStep[]; stuck: OpenStep[] };
}

/** What a chat note can be about: one owner request with its short name, fixed colour, step task ids, and the keys of its open and newest ended runs. */
export interface Topic {
  id: number; name: string; hue: 0 | 1 | 2 | 3; steps: number[]; runs: string[];
  /** The request's whole title; absent when the name already says it, and from an older host. */
  title?: string;
  /** When it came in and, once closed, when that was (ms); absent from an older host. */
  from?: number;
  to?: number;
}

export interface Board {
  /** The newest owner requests, closed ones included (`board` verb only); absent when the task system is off or there are none. */
  topics?: Topic[];
  /** The owner's requests as journeys (host-built, `board` verb only); absent when the task system is off or there are none. Old clients ignore it. */
  journeys?: Journey[];
  /** What became of the owner's newest messages, for those that are a request (`board` verb only); absent when there are none. */
  fates?: MessageFate[];
  /** The live cards of this chat's recent requests (`board` verb only); absent from an older host, when there are none, or when their read fails. */
  cards?: RequestCard[];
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
  /** What the chat does now and why (`chatState`), computed for each `list`; no `detail` (the row has `exit` and `lastError`). Absent from an older host, or when its facts cannot be read. */
  state?: WorkView;
}

/** Longest summary line and debt text. */
export const BOARD_LINE_MAX = 120;
export const GIT_CACHE_MS = 60_000;
export const GIT_CMD_TIMEOUT_MS = 2_000;
export const BOARD_CLOSE_TIMEOUT_MS = 1_500;
export const CARD_NEXT_MAX = 3;
export const OVERVIEW_REFRESH_MS = 60_000;

/** One task of a manager as the board reads it (host-gathered rows of the tasks store). */
export interface BoardTask {
  id: number;
  title: string;
  status: "backlog" | "todo" | "in_progress" | "review" | "done" | "blocked" | "cancelled";
  priority: 0 | 1 | 2 | 3;
  assigneeName?: string | null;
  assigneeRole?: string | null;
  why?: string | null;
  doneAt?: number | null;
  unverified?: boolean;
  createdAt?: number;
  /** From `movedTimes`; absent for a task that never moved. */
  movedAt?: number;
  from?: StepFrom;
}

/** Git debt of one working directory; `unpushed` null = no upstream. */
export interface BoardGit {
  unpushed: number | null;
  noUpstream: boolean;
  unreleased: number;
  todo: number;
}

/** Everything buildBoard needs, gathered by the host. Pure data. */
export interface BoardInput {
  managerId: string;
  now: number;
  working: boolean;
  /** The manager's last open tool, else "thinking". */
  managerLast: string;
  /** This manager's tasks (open, plus done since prevCard). */
  tasks: BoardTask[];
  /** Open task runs, for NowRow.task = "T-n title". */
  runs: { taskId: number; workerKey: string }[];
  /** Already shaped by the host; buildBoard fills `task` from `runs` when empty. */
  workers: NowRow[];
  shells: NowRow[];
  /** Open verify records and tasks with unverified=1: `rid` the ref, `text` one human sentence, `verify` a report's facts. */
  unverified: { rid: string; text: string; verify?: VerifyFacts }[];
  /** Pending approvals, "waits on you: <tool>". */
  questions: string[];
  skipped: number;
  /** null = git failed or not a repo: no git debt. */
  git: BoardGit | null;
  /** DONE reports since prevCard that no run links to, each as a short human line (the head of its brief). */
  doneRecords: string[];
  stalled: boolean;
  prevCard: Card | null;
}

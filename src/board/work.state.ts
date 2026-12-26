import type { ApprovalKind } from "../host/approvals.ts";
import { stoppedExit } from "../host/drive.rules.ts";
import type { ExitReason, ManagerRecord, ManagerStatus, TurnError } from "../host/host.types.ts";
import type { ManagerRow } from "../server/managers.types.ts";
import { isOpen, type TaskListItem, type TaskStatus } from "../tasks/tasks.types.ts";
import { calmError, errorPassed } from "../web/lib/managers.status.ts";
import type { StepState } from "./board.types.ts";

// The one source of "what is it doing": a state plus a reason for a chat, a request, a step and a project, used by the host and
// the page (docs/plans/improve-backbone.md §1). Pure: no node imports, no store; the only runtime imports are pure helpers.

export type WorkState = "waiting" | "failed" | "working" | "paused" | "next" | "idle" | "done";
export type WorkReason =
  | "approval" | "question" | "parked" // waiting
  | "crash" | "turn-failed" | "blocked" // failed
  | "turn" | "workers" | "shell" | "switching" // working
  | "budget" | "stopped" | "connection" | "resuming" | "asleep" | "check" | "quiet" // paused
  | "not-started" | "ready" | "finished"; // next, idle, done

/** `since` = when that state began, null when the facts do not say; `workers` = runs going now; `asks` = open filed questions, also while working. */
export interface WorkView { state: WorkState; reason: WorkReason; since: number | null; workers: number; asks: number; detail?: string; /** When it starts again by itself (ISO); only on paused/resuming. */ until?: string }

export interface ChatFacts {
  status: ManagerStatus;
  exit: ManagerRecord["exit"];
  resumeAt?: string;
  lastTurnOk?: boolean;
  lastError?: TurnError;
  /** `conn.at`: when its child was last started, which ends an earlier failure (`errorPassed`). */
  conn?: ManagerRecord["conn"];
  turnOpen: boolean;
  workers: number;
  shells: number;
  /** The budget is paused now (`budgetHolds`: an exit whose pause was lifted does not count). */
  budgetPaused: boolean;
  ownerStopped: boolean;
  approvals: { kind: ApprovalKind; at: number }[];
  /** Open filed questions of the chat. */
  asks: number;
  lastEventAt: number | null;
}

export interface RequestFacts {
  status: TaskStatus;
  why: string | null;
  steps: { status: TaskStatus; parked: boolean; liveRun: boolean }[];
  /** Runs of the request and of its steps together. */
  liveRuns: number;
  endedRuns: number;
  /** Only approvals whose `agentId` is one of this request's runs; one without `agentId` belongs to the chat. */
  approvals: number;
  asks: number;
  /** The chat's turn is open and this is the request of the owner's last filed message. */
  current: boolean;
  chat: WorkView;
}

const CRASHES: ReadonlySet<ExitReason> = new Set<ExitReason>(["crash", "crash-loop", "crash-unsafe", "startup-failed", "missing-transcript"]);
const time = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** Ended by a crash, or cut mid-work. A budget cut is also marked `interrupted`, but it is the budget's pause. */
const crashed = (exit: ChatFacts["exit"]): boolean => !!exit && (CRASHES.has(exit.reason) || (exit.problem === "interrupted" && exit.reason !== "budget"));

/** A turn that failed by itself and still stands. A cut turn (`interrupted`) and a chat parked with no usable connection are told by their exit. */
const turnFailed = (f: ChatFacts): boolean =>
  f.lastTurnOk === false && f.exit?.reason !== "connection" && f.lastError?.class !== "interrupted" && !(f.lastError && calmError(f.lastError)) && !errorPassed(f);

/** The state of one chat; the first match wins, in the order of the design's table. `now` only tells whether `resumeAt` is ahead. */
export function chatState(f: ChatFacts, now: number = Date.now()): WorkView {
  const view = (state: WorkState, reason: WorkReason, since: number | null, detail?: string): WorkView =>
    ({ state, reason, since, workers: f.workers, asks: f.asks, ...(detail ? { detail } : {}) });
  const exitAt = time(f.exit?.at);
  const exited = (state: WorkState, reason: WorkReason) => view(state, reason, exitAt ?? f.lastEventAt, f.exit?.detail);

  if (f.approvals.length) {
    const oldest = f.approvals.reduce((a, b) => (b.at < a.at ? b : a));
    return view("waiting", oldest.kind === "question" ? "question" : "approval", oldest.at);
  }
  if (crashed(f.exit)) return (time(f.resumeAt) ?? 0) > now ? { ...exited("paused", "resuming"), until: f.resumeAt } : exited("failed", "crash");
  if (f.lastError?.retrying) return view("working", "switching", time(f.lastError.at));
  if (f.turnOpen || f.status === "starting") return view("working", "turn", null);
  if (f.workers > 0) return view("working", "workers", null);
  if (f.shells > 0) return view("working", "shell", null);
  if (turnFailed(f)) return view("failed", "turn-failed", time(f.lastError?.at), f.lastError?.message);
  if (f.asks > 0) return view("waiting", "question", null);
  if (f.exit?.reason === "budget" && f.budgetPaused) return exited("paused", "budget");
  if (f.exit?.reason === "connection") return exited("paused", "connection");
  if (f.ownerStopped) return exited("paused", "stopped");
  if (f.status === "suspended" || f.status === "exited") return exited("paused", "asleep");
  return view("idle", "ready", f.lastEventAt);
}

/** Pauses of the chat that hold its started requests too. */
const HOLDS: ReadonlySet<WorkReason> = new Set<WorkReason>(["budget", "connection", "stopped"]);
const STARTED: ReadonlySet<TaskStatus> = new Set<TaskStatus>(["in_progress", "review", "done"]);

/** The state of one owner request; the first match wins, in the order of the design's table. */
export function requestState(f: RequestFacts): WorkView {
  const steps = f.steps.filter((s) => s.status !== "cancelled");
  const workers = Math.max(f.liveRuns, steps.filter((s) => s.liveRun).length);
  const view = (state: WorkState, reason: WorkReason, detail?: string | null): WorkView =>
    ({ state, reason, since: null, workers, asks: f.asks, ...(detail ? { detail } : {}) });

  if (!isOpen(f.status)) return view("done", "finished");
  if (f.approvals > 0) return view("waiting", "approval");
  if (workers > 0) return view("working", "workers");
  if (f.current) return view("working", "turn");
  if (f.asks > 0) return view("waiting", "question");
  if (steps.some((s) => s.parked && isOpen(s.status))) return view("waiting", "parked", f.why);
  if (f.status === "blocked" || steps.some((s) => s.status === "blocked")) return view("failed", "blocked", f.why);
  const started = f.endedRuns > 0 || STARTED.has(f.status) || steps.some((s) => STARTED.has(s.status));
  if (started && (f.chat.state === "failed" || (f.chat.state === "paused" && HOLDS.has(f.chat.reason)))) {
    return { ...view(f.chat.state, f.chat.reason, f.chat.detail), since: f.chat.since };
  }
  if (f.status === "review" || (steps.length > 0 && steps.every((s) => s.status === "done"))) return view("paused", "check", f.why);
  return started ? view("paused", "quiet", f.why) : view("next", "not-started");
}

const PROJECT_ORDER: readonly WorkState[] = ["waiting", "failed", "working", "paused", "idle"];

/** The state of a project: its most urgent chat's (the first one listed on a tie), with the workers and questions of all of them. */
export function projectState(chats: readonly WorkView[]): WorkView {
  const top = PROJECT_ORDER.flatMap((s) => chats.find((c) => c.state === s) ?? [])[0];
  const sum = (key: "workers" | "asks") => chats.reduce((n, c) => n + c[key], 0);
  return { ...(top ?? { state: "idle", reason: "ready", since: null }), workers: sum("workers"), asks: sum("asks") };
}

/** One step's state, in the order of the request's rows; null = not shown (cancelled). `live` = a run is on it now, `waiting` = parked on the owner. */
export function stepState(t: { status: TaskStatus; parked: boolean }, live: boolean): StepState | "waiting" | null {
  if (t.status === "cancelled") return null;
  if (t.status === "done") return "done";
  if (live) return "doing";
  if (t.parked) return "waiting";
  if (t.status === "blocked" || t.status === "review") return t.status;
  return "next"; // in progress with no run: its worker ended without moving it
}

/** In progress with no live worker (none ever, or the last run ended) and no task change for this long: the manager gets a nudge. */
export const STUCK_MS = 15 * 60_000;
/** In progress with a live worker but no task change for this long: the worker is running and silent. */
export const STUCK_LIVE_MS = 60 * 60_000;
const MINUTE_MS = 60_000;

/**
 * Whether an in-progress task looks stuck, or null; the page words it. "No task change" is `updatedAt` (the board has no per-worker activity time):
 * - no live worker (no run, or the newest run ended) and idle over STUCK_MS;
 * - a live worker (newest run not ended) and idle over STUCK_LIVE_MS.
 */
export function stuck(t: Pick<TaskListItem, "runs" | "updatedAt" | "lastRun">, now: number): { live: boolean; idleMin: number } | null {
  const idle = now - t.updatedAt;
  const live = t.lastRun ? t.lastRun.endedAt == null : t.lastRun === undefined && t.runs > 0; // a list without lastRun: any run counts as live
  return idle > (live ? STUCK_LIVE_MS : STUCK_MS) ? { live, idleMin: Math.round(idle / MINUTE_MS) } : null;
}

/** The budget still pauses the chat it stopped: the host marks the exit `lifted` once the pause is over. */
export const budgetHolds = (exit: ManagerRecord["exit"]): boolean => exit?.reason === "budget" && !exit.lifted;

/** The facts a list row holds, for a row an older host sent without `state`. What it cannot know is never claimed: no filed questions, no shells. */
export const factsOfRow = (m: ManagerRow): ChatFacts => {
  const lastEventAt = time(m.lastEventAt);
  const owner = m.waitingOn?.kind === "owner" ? m.waitingOn : null;
  const asking = !!owner || m.status === "needs_you" || m.outside?.status === "waiting";
  return {
    status: m.status, exit: m.exit, resumeAt: m.resumeAt, lastTurnOk: m.lastTurnOk, lastError: m.lastError, conn: m.conn,
    turnOpen: m.status === "working" || m.outside?.status === "busy",
    workers: m.workers ?? m.outside?.workers ?? (m.waitingOn?.kind === "workers" ? m.waitingOn.workers.length : 0),
    shells: 0, budgetPaused: budgetHolds(m.exit), ownerStopped: stoppedExit(m) || m.ownerStopHeld === true,
    approvals: asking ? [{ kind: owner?.what ?? "tool", at: time(owner?.since) ?? lastEventAt ?? time(m.createdAt) ?? 0 }] : [],
    asks: 0, lastEventAt,
  };
};

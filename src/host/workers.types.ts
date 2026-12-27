// Worker (subagent) shapes shared by the host and the web. Types only, no node imports, so the web can import it.

/**
 * Where a manager's worker is. `paused`/`stopped` can come from the host's own control (`by`). `stopping` = the manager
 * was asked to TaskStop it and no task event or TaskStop result has confirmed it yet.
 */
export type WorkerStatus = "running" | "stopping" | "paused" | "stopped" | "completed" | "failed";

/** One worker of a manager, as the host lists it. `taskId` = the CLI task id, else the agent id, else the Agent tool_use id. */
export interface WorkerView {
  taskId: string;
  agentId: string | null;
  type: string;
  description: string;
  status: WorkerStatus;
  /** Who paused or stopped it through the host (`host` = reap, crash or host restart); null when the CLI reported the status. */
  by: "manager" | "owner" | "host" | null;
  startedAt: string;
  /** ISO time its latest resume set it running again; absent when never resumed. */
  resumedAt?: string;
  lastTool: string | null;
  /** Its latest unanswered Bash call touches git, is owner-only or controls the host. */
  unsafe: boolean;
  transcriptPath: string | null;
  /** Set when the host put a `stopping` worker back to `running` because the stop was never confirmed. */
  lastNote?: string;
  /** The manager's Agent call that started it; absent when the host never saw it (terminal mode). */
  toolUseId?: string;
  /** ISO time it stopped, completed or failed. */
  endedAt?: string;
  /** What it reported back: secrets masked, at most WORKER_RESULT_MAX characters. */
  result?: string;
  /** The Agent call of the worker that started this one (a nested worker, chat mode); absent for the manager's own calls. */
  parentToolUseId?: string;
  /** The worker's own name from its Agent call ("wkr-coder-01"). */
  name?: string;
  /** Context size of its latest request (input + cache + output tokens), from its transcript; absent until it has one. */
  tokens?: number;
  /** From the worker's heartbeat: last beat (ms epoch), whole minutes idle, and stalled (silent past `STALL_AFTER_MS`). */
  lastActiveAt?: number;
  idleMin?: number;
  stalled?: boolean;
  /** Plain warnings: running past twice its size label, or editing files outside its brief (`workers.size.ts`). */
  warnings?: string[];
  /** Supervision (watchdog): expected and elapsed whole minutes, the open alert line, who it waits on, and its verified report (rid and one-line label). */
  expectedMin?: number;
  elapsedMin?: number;
  alert?: string;
  /** The open alert reached the owner (the manager did not act within the act window). */
  escalated?: boolean;
  waitsOn?: string;
  /** Work tokens the worker has used and its role's budget (the watchdog's budget monitor). */
  workUsed?: number;
  workBudget?: number;
  rid?: string;
  verify?: string;
}

/** What a stopped worker was asked to do, for a re-launch. Host-only: the prompt never fans out to clients. */
export interface WorkerBrief {
  type: string;
  description: string;
  prompt: string;
}

/** A resumable worker kept across children and host restarts (`workers.carry.ts`). Host-only (it holds the brief). */
export interface CarriedWorker {
  view: WorkerView;
  brief: WorkerBrief;
  /** The outage note already named it: it is never named again. */
  noted?: boolean;
}

// Worker (subagent) shapes shared by the host and the web. Types only, no node imports, so the web can import it.

/** Where a manager's worker is. `paused`/`stopped` can come from the host's own control (`by`). */
export type WorkerStatus = "running" | "paused" | "stopped" | "completed" | "failed";

/** One worker of a manager, as the host lists it. `taskId` = the CLI task id, else the agent id, else the Agent tool_use id. */
export interface WorkerView {
  taskId: string;
  agentId: string | null;
  type: string;
  description: string;
  status: WorkerStatus;
  /** Who paused or stopped it through the host; null when the CLI reported the status. */
  by: "manager" | "owner" | null;
  startedAt: string;
  lastTool: string | null;
  /** Its latest unanswered Bash call touches git, is owner-only or controls the host. */
  unsafe: boolean;
  transcriptPath: string | null;
}

/** What a stopped worker was asked to do, for a re-launch. Host-only: the prompt never fans out to clients. */
export interface WorkerBrief {
  type: string;
  description: string;
  prompt: string;
}

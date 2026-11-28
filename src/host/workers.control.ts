import { CliError } from "../cli.error.ts";
import { appendApprovalAudit, type ApprovalAuditLine } from "./approvals.audit.ts";
import type { HostHandler } from "./host.socket.ts";
import { hostLog } from "./host.state.ts";
import type { WorkerAction, WorkerControlResult } from "./host.types.ts";
import type { WorkerBrief, WorkerStatus, WorkerView } from "./workers.types.ts";

// The owner's worker control (`workers.control`): stop, pause or resume a manager's background worker. The host stops
// a task through the child's control channel; when that fails, it asks the manager to run TaskStop itself.

/** Max characters of the saved brief in a resume turn. */
export const RESUME_BRIEF_MAX = 4000;
const PREFIX = "[claude-manager]";

/** What control needs of one live manager child (`ManagerRegistry.workerControl`). */
export interface LiveWorkers {
  workers: {
    find(taskId: string): WorkerView | null;
    list(): WorkerView[];
    brief(taskId: string): WorkerBrief | null | undefined;
    markControlled(taskId: string, status: WorkerStatus, by: "owner"): void;
  };
  /** `ChatProcess.stopTask`: rejects on an error ack or a timeout. */
  stopTask(taskId: string): Promise<unknown>;
  /** A user turn now. */
  send(text: string): Promise<void>;
  /** A note that doesn't cut a running turn: queued for the next send, or sent now when the manager is idle. */
  note(text: string): Promise<void>;
}

export interface WorkersControlDeps {
  /** 404 unknown manager; null = no live host child. */
  live(managerId: string): LiveWorkers | null;
  /** Workers of a manager with or without a child (404 unknown manager). */
  list(managerId: string): WorkerView[];
  audit?: (line: ApprovalAuditLine) => string | null;
  log?: (line: string) => void;
  now?: () => Date;
}

const DONE: Record<WorkerAction, WorkerControlResult["outcome"]> = { stop: "stopped", pause: "paused", resume: "resumed" };
const ACTIONS = Object.keys(DONE) as WorkerAction[];
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Why `action` can't apply to `w` now (409), or null. */
function refusal(w: WorkerView, action: WorkerAction, force: boolean): string | null {
  if (action === "resume") return (w.status === "paused" || w.status === "stopped") && w.by === "owner" ? null : "only a worker the owner paused or stopped can resume";
  if (w.status !== "running") return `worker is ${w.status}, not running`;
  return w.unsafe && !force ? "unsafe: its open call touches git, is owner-only or controls the host; use force" : null;
}

/** The resume turn: a new background Agent of the same type, told to read the old transcript first. */
export function resumeTurn(w: WorkerView, brief: WorkerBrief): string {
  const read = w.transcriptPath ? `read ${w.transcriptPath} and ` : "";
  return `${PREFIX} Owner: resume worker ${w.type} (${w.taskId}). Start a new background Agent of type "${brief.type || w.type}" with this prompt:\n\n` +
    `You are continuing a paused run; ${read}check files before redoing anything.\n\n${brief.prompt.slice(0, RESUME_BRIEF_MAX)}`;
}

async function apply(live: LiveWorkers, w: WorkerView, action: WorkerAction, log?: (line: string) => void): Promise<WorkerControlResult> {
  const { taskId } = w;
  if (action === "resume") {
    const brief = live.workers.brief(taskId);
    if (!brief) return { taskId, outcome: "refused", reason: "no saved brief to resume from" };
    await live.send(resumeTurn(w, brief));
    live.workers.markControlled(taskId, "running", "owner");
    return { taskId, outcome: "resumed" };
  }
  const status = action === "stop" ? "stopped" : "paused";
  try {
    await live.stopTask(taskId);
  } catch (err) {
    // The control channel refused or timed out: the manager stops it with its own TaskStop.
    log?.(`worker ${taskId}: stop_task failed, asking the manager: ${msg(err)}`);
    await live.send(`${PREFIX} Owner: run TaskStop ${taskId} now and don't restart it.`);
    live.workers.markControlled(taskId, status, "owner");
    return { taskId, outcome: status, reason: "via manager" };
  }
  live.workers.markControlled(taskId, status, "owner");
  await live.note(`${PREFIX} The owner ${status} worker ${w.type} (${taskId}). Don't restart it.`);
  return { taskId, outcome: status };
}

/** `workers.list` and `workers.control`. Owner-only: reachable through the host socket alone. */
export function workersHandlers(d: WorkersControlDeps): { "workers.list": HostHandler<"workers.list">; "workers.control": HostHandler<"workers.control"> } {
  const audit = d.audit ?? appendApprovalAudit;
  const log = d.log ?? hostLog;
  const record = (managerId: string, action: WorkerAction, by: string, r: WorkerControlResult) => {
    const err = audit({
      ts: (d.now?.() ?? new Date()).toISOString(), kind: "worker", manager_id: managerId, approval_id: r.taskId, tool: action, decision: r.outcome, by, latency_ms: 0,
    });
    if (err) log(err);
  };

  return {
    "workers.list": (args) => ({ workers: d.list(reqStr(args, "managerId")) }),
    "workers.control": async (args) => {
      const managerId = reqStr(args, "managerId");
      const by = reqStr(args, "by");
      const action = args.action;
      if (!ACTIONS.includes(action)) throw new CliError(`action must be one of: ${ACTIONS.join(", ")}`);
      const all = args.all === true;
      const taskId = args.taskId === undefined ? undefined : reqStr(args, "taskId");
      if (all === (taskId !== undefined)) throw new CliError("give exactly one of taskId or all");
      const force = args.force === true;
      const live = d.live(managerId); // 404 first
      if (!live) throw new CliError(`manager ${managerId} has no live host child (terminal mode); control its workers there`, 501, "conflict");

      if (taskId !== undefined) {
        const w = live.workers.find(taskId);
        if (!w) throw new CliError(`worker ${taskId} of manager ${managerId} not found`, 1, "not_found");
        const why = refusal(w, action, force);
        const r = why ? { taskId, outcome: "refused" as const, reason: why } : await apply(live, w, action, log);
        record(managerId, action, by, r);
        if (r.outcome === "refused") throw new CliError(`worker ${taskId}: ${r.reason}`, 1, "conflict");
        return { results: [r] };
      }
      const results: WorkerControlResult[] = [];
      const targets = live.workers.list().filter((w) => (action === "resume" ? w.by === "owner" && (w.status === "paused" || w.status === "stopped") : w.status === "running"));
      for (const w of targets) {
        const why = refusal(w, action, force);
        const r = why ? { taskId: w.taskId, outcome: "refused" as const, reason: why } : await apply(live, w, action, log);
        record(managerId, action, by, r);
        results.push(r);
      }
      return { results };
    },
  };
}

function reqStr(args: unknown, key: string): string {
  const v = args && typeof args === "object" ? (args as Record<string, unknown>)[key] : undefined;
  if (typeof v !== "string" || !v) throw new CliError(`${key} must be a non-empty string`);
  return v;
}

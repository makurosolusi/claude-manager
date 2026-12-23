import type { MapState, ToolUse, UiEvent } from "./chat.events.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import type { WorkersSaved } from "./workers.rec.ts";

// Shapes of the lossless host restart (handoff): the old host leaves each live chat child running and writes
// `chat/<id>/handoff.json`; the new host adopts the child and handles its output from the saved offset on.

/** Version of `handoff.json`; a file with another version is ignored (the child is cut and resumed). */
export const HANDOFF_VERSION = 1;

/** What `host restart` reports once the new host answers. `workLost` is computed, never a constant. */
export interface RestartReport {
  /** Wall time from the restart request to the new host's first ping. */
  ms: number;
  /** Chat children the new host adopted live. */
  reattached: number;
  /** Managers resumed with `--resume` (PTY children after the quiet-wait, children that died, failed adoptions). */
  resumed: number;
  /** Children that were cut mid-work (no handoff possible: PTY past the drain limit, old host, writer not drained). */
  cut: number;
  /** (sent − echoed) + (written − published lines) + cut. */
  workLost: number;
  /** Set when the old host did not speak the handoff protocol and stopped its children instead. */
  oneTimeCut?: boolean;
}

/** What the new host's boot did with the previous run's children (exposed as `ping.boot`). */
export interface BootReport {
  /** Chat children adopted live from `handoff.json`. */
  reattached: number;
  /** Managers resumed or left to resume: a child that died in the gap (drained, then the normal exit path) or a failed adoption (stopped, resumed with the host-restart note). */
  resumed: number;
  /** Time spent loading snapshots and handling the gap's output. */
  replayMs: number;
  /** Measured loss: stdin lines never echoed that could not be re-queued, plus output lines never published. */
  lost: number;
}

/** Files of one chat child under `host/chat/<id>/` (dir 0700, files 0600). */
export interface ChildPaths {
  dir: string;
  /** The child's stdin: a FIFO the host opens O_RDWR (recreated on every spawn). */
  inFifo: string;
  /** The child's stdout, append-only. */
  out: string;
  /** The child's stderr, append-only. */
  err: string;
  /** Every line the host wrote to stdin, in order (uuids are matched against `--replay-user-messages` echoes). */
  inLog: string;
  /** `ChildMeta`, written at spawn. */
  meta: string;
  /** `HandoffFile`, written by `handoffAll`. */
  handoff: string;
}

/** `meta.json`: identity of the spawned child, so a reused pid is never adopted. */
export interface ChildMeta {
  pid: number;
  /** Process start time (ms since epoch, `ps -o lstart` resolution: 1 s). */
  startMs: number;
}

/** The ChatProcess state a new host needs to carry on exactly where the old one stopped. */
export interface ChildSnapshot {
  /** Byte offset in `out` just after the last whole line the old host handled. */
  offset: number;
  /** Byte offset in `err` already folded into `stderrTail`. */
  errOffset: number;
  ring: UiEvent[];
  mapState: MapState;
  openCalls: ToolUse[];
  /** Approvals the child is waiting on. */
  pending: PermissionRequest[];
  sessionId: string;
  permissionMode: string;
  capabilities: string[] | null;
  stderrTail: string;
  /** User turns written to stdin and not yet echoed by the child (re-queued to the next child if it exits). */
  unechoed: { uuid: string; text: string }[];
}

export interface HandoffClock {
  createdAt: string;
  /** Only on a long-waiting card: the manager folder's branch and the target file's stamp when it was made. */
  branch?: string;
  file?: string;
}

/** `handoff.json`. */
export interface HandoffFile extends ChildSnapshot {
  v: typeof HANDOFF_VERSION;
  id: string;
  pid: number;
  startMs: number;
  /** Request ids of pending approvals already bridged (and notified) by the old host: the new host must not notify again. */
  notified: string[];
  /** Approval id of each pending request (request id -> approval id), so a restored approval keeps the id its buttons carry. */
  approvalIds?: Record<string, string>;
  /** When each pending card was made (by request id), so the next host does not start its clock again. */
  approvalClocks?: Record<string, HandoffClock>;
  /** The child's workers and background shells, so the next host still counts them as busy (older files: none). */
  workers?: WorkersSaved;
  /** Registry flags of the live child. */
  turnOpen: boolean;
  activeAt: number;
  savedAt: number;
}

/** Result of `registry.handoffAll()`. */
export interface HandoffSummary {
  /** Chat children left running with a `handoff.json`. */
  handedOff: string[];
  /** Children stopped instead (PTY past the drain limit, writer not drained in time, Windows): resumed by the next host. */
  cut: string[];
  /** Quiet terminal children stopped during the handoff (recorded as a host restart; nothing was cut). */
  stopped?: string[];
  ms: number;
}

/** `registry.handoffAll()`: stops timers' effects on children, awaits each writer drain, writes `handoff.json`, never signals a child. */
export type HandoffAll = () => Promise<HandoffSummary>;

/** `registry.reattachAll()`: the boot adoption started by the constructor; idempotent, resolves once every adoption settled. */
export type ReattachAll = () => Promise<BootReport>;

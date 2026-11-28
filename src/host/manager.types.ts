import type { ManagersSettings } from "../config/config.managers.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import type { Approval, Approvals } from "./approvals.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";
import type { Ring } from "./chat.ring.ts";
import type { Warning } from "./health.ts";
import type { ChatProcess, ChatSpawnOptions, ChatTimeouts, Exit } from "./chat.process.ts";
import type { ExitReason, HostEvent, HostState, ManagerRecord } from "./host.types.ts";
import type { WorkerRegistry } from "./workers.registry.ts";
import type { WorkerView } from "./workers.types.ts";

/** What `ManagerRegistry` is built from; everything with a side effect is injectable for tests. */
export interface RegistryDeps {
  /** Defaults to `ChatProcess.spawn`. */
  spawn?: (cmd: string[], opts: ChatSpawnOptions) => ChatProcess;
  /** The `claude` argv prefix, e.g. `["claude"]` or `[$CLAUDE_MANAGER_CLAUDE_BIN]`. */
  claudeBin: string[];
  approvals: Approvals;
  /** Vault restore (PLAN/10 §7.2), run before every resume. `true` = it copied the vault file back (the chat is told). */
  restore?: (id: string) => void | boolean | Promise<void | boolean>;
  /** How long `adopt` waits for a refused resume; defaults to `CONTINUE_PROBE_MS`. */
  continueProbeMs?: number;
  onEvent: (e: HostEvent) => void;
  now?: () => Date;
  settings: ManagersSettings;
  /** Policy snapshot for `awayDecision`; null = no policy. Must not throw: an unreadable file is null (the owner is asked). */
  loadSnapshot: () => PolicySnapshot | null;
  /** Previous run's state; defaults to `loadState()`. */
  state?: HostState;
  /** Defaults to `saveStateDebounced`. */
  save?: (s: HostState) => void;
  /** Base child env; defaults to `process.env`. Read at every spawn. */
  env?: Record<string, string | undefined>;
  timeouts?: Partial<ChatTimeouts>;
  /** The MCP server command; defaults to this binary (or the dev opt-in source run) with `mcp serve --manager <id>`. */
  mcpServer?: (id: string) => { command: string; args: string[] };
  log?: (line: string) => void;
  /** Locates a session's transcript file; defaults to `findTranscript`. */
  findTranscript?: (sessionId: string) => string | null;
  /** How long a leftover child of the previous host gets after SIGTERM before SIGKILL; defaults to `ORPHAN_TERM_WAIT_MS`. */
  orphanWaitMs?: number;
  /** Rewrites the first user turn written to a new child (brain injection, PLAN/12 §6); identity when unset. */
  firstTurn?: (rec: ManagerRecord, text: string) => string;
  /** Extra `--add-dir` entries for a child (the project brain dir). */
  addDirs?: (rec: ManagerRecord) => string[];
}

/** Brain checkpoint state of the manager's project (`Checkpointer.status`). */
export interface BrainStatus {
  running: boolean;
  lastCheckpointAt?: string;
  failure?: { at: string; cause: string };
  costWeek: { weekStart: string; usd: number };
}

/** `status(id)`: the record, the ring snapshot, open tool calls and pending approvals. */
export interface ManagerStatusView {
  manager: ManagerRecord;
  events: UiEvent[];
  openCalls: ToolUse[];
  approvals: Approval[];
  /** `crashMaxResumes`, the M of "Restarted after crash · N/M". */
  crashMax: number;
  /** Background workers of the live child, or of the last one (marked stopped once it exited). */
  workers: WorkerView[];
  /** Added by the host's `status` verb; the registry itself doesn't compute it. */
  health?: Warning[];
  /** Added by the host's `status` verb: checkpoints of `manager.brainKey`. */
  brain?: BrainStatus;
}

/** Registry-internal state of one running child. */
export interface LiveChild {
  child: ChatProcess;
  turnOpen: boolean;
  activeAt: number;
  /** Agent/Task calls without a result, across turns (the ring clears per turn). */
  agents: Set<string>;
  /** Set by our own stop (owner, reaped); null = the child ended by itself. */
  stopReason: ExitReason | null;
  /** A user turn was written to this child (no `init` before the first one is normal). */
  sent: boolean;
  /** This child's workers, fed by every chat event; disposed when the child exits. */
  workers: WorkerRegistry;
}

/** What the child looked like when it ended (crash recovery classifies from it). */
export interface ExitInfo {
  openCalls: ToolUse[];
  /** The dead child's ring (events since the start of its last turn). */
  ring: Ring;
  /** A turn was running. */
  turnOpen: boolean;
  /** Approvals that were pending (the registry has denied them by now). */
  pendingApprovals: number;
  /** A user turn was written to the child. */
  sent: boolean;
}

/** Runs after a child exit, with the updated record. */
export type ChildExitHook = (manager: ManagerRecord, exit: Exit, info: ExitInfo) => void;

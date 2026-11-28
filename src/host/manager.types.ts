import type { ManagersSettings } from "../config/config.managers.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import type { Approval, Approvals } from "./approvals.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";
import type { ChatProcess, ChatSpawnOptions, ChatTimeouts, Exit } from "./chat.process.ts";
import type { ExitReason, HostEvent, HostState, ManagerRecord, ManagerStatus } from "./host.types.ts";

/** A stored record: ManagerRecord plus its last status (kept in state.json so a restart knows who was `working`). */
export type StoredManager = ManagerRecord & { status: ManagerStatus };

/** What `ManagerRegistry` is built from; everything with a side effect is injectable for tests. */
export interface RegistryDeps {
  /** Defaults to `ChatProcess.spawn`. */
  spawn?: (cmd: string[], opts: ChatSpawnOptions) => ChatProcess;
  /** The `claude` argv prefix, e.g. `["claude"]` or `[$CLAUDE_MANAGER_CLAUDE_BIN]`. */
  claudeBin: string[];
  approvals: Approvals;
  /** Vault restore (PLAN/10 §7.2), run before every resume. */
  restore?: (id: string) => void | Promise<void>;
  onEvent: (e: HostEvent) => void;
  now?: () => Date;
  settings: ManagersSettings;
  /** Policy snapshot for `awayDecision`; null = no policy. */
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
}

/** `status(id)`: the record, the ring snapshot, open tool calls and pending approvals. */
export interface ManagerStatusView {
  manager: StoredManager;
  events: UiEvent[];
  openCalls: ToolUse[];
  approvals: Approval[];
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
}

/** Runs after a child exit, with the updated record. */
export type ChildExitHook = (manager: StoredManager, exit: Exit, openCalls: ToolUse[]) => void;

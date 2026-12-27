import type { ManagersSettings } from "../config/config.managers.ts";
import type { TurnTail } from "../managers/turn.parts.ts";
import type { PermissionMode, PolicySnapshot } from "../policy/policy.types.ts";
import type { Approval, Approvals } from "./approvals.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";
import type { Ring } from "./chat.ring.ts";
import type { Warning } from "./health.ts";
import type { ChatProcess, ChatSpawnOptions, ChatTimeouts, Exit } from "./chat.process.ts";
import type { CutBy, ExitReason, HostEvent, HostState, ManagerRecord } from "./host.types.ts";
import type { OpenMessage } from "./manager.message.ts";
import type { PtyProcess, PtySpawnOptions } from "./pty.process.ts";
import type { TerminalWorkers } from "./workers.ledger.ts";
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
  /** Previous run's state; defaults to `loadBootState()` (throws on a bad record). */
  state?: HostState;
  /** Defaults to `saveStateDebounced`. */
  save?: (s: HostState) => void;
  /** Base child env; defaults to `process.env`. Read at every spawn. */
  env?: Record<string, string | undefined>;
  timeouts?: Partial<ChatTimeouts>;
  /** The MCP server command; defaults to this binary (or the dev opt-in source run) with `mcp serve --manager <id>`. */
  mcpServer?: (id: string) => { command: string; args: string[] };
  log?: (line: string) => void;
  /** "Keep prompt text" (`storePromptText`), read at each owner prompt that could title a chat; defaults to the config file. */
  keepPromptText?: () => boolean;
  /** Locates a session's transcript file; defaults to `findTranscript`. */
  findTranscript?: (sessionId: string) => string | null;
  /** How long a leftover child of the previous host gets after SIGTERM before SIGKILL; defaults to `ORPHAN_TERM_WAIT_MS`. */
  orphanWaitMs?: number;
  /** Rewrites the first user turn written to a new child (brain injection, PLAN/12 §6); identity when unset. */
  firstTurn?: (rec: ManagerRecord, text: string) => string;
  /** Awaited under the writer lock before a chat turn is written to the child (Undo history snapshot); must not throw. */
  beforeTurn?: (rec: ManagerRecord, uuid: string) => Promise<void>;
  /** Extra `--add-dir` entries for a child (the project brain dir). */
  addDirs?: (rec: ManagerRecord) => string[];
  /** Spawns a terminal-mode child; defaults to `PtyProcess.spawn`. */
  ptySpawn?: (cmd: string[], opts: PtySpawnOptions) => PtyProcess;
  /** Budget gate input (PLAN/15): money left for a manager today. null = no limit; 0 or less = a chat spawn is a 409. */
  /** `paused`: the spending pause; a message waiting in line (start.line.ts) does not start its chat while it lasts. */
  budget?: { remainingUsd(id: string): number | null; paused?(id: string): boolean };
  /**
   * The mod inputs for the next child (`modSpawnExtras`), awaited right before each spawn so a fresh install is picked
   * up; null, unset or a rejection = none (a broken mod never stops a manager from starting).
   */
  mod?: () => Promise<ModLaunch | null>;
  /** The permission mode the next child starts in (the active preset, `managerMode`); undefined = the host's own default. Must not throw. */
  permissionMode?: (rec: ManagerRecord) => PermissionMode | undefined;
  /** The mode Claude Code's own settings start a chat of `rec` in (`settingsMode`), for a chat nothing else names a mode of. */
  settingsMode?: (rec: ManagerRecord) => PermissionMode | undefined;
}

/** Extra child inputs of the mod (from `modSpawnExtras`): the plugin dir (unset = mod off) and env. */
export interface ModLaunch {
  /** Passed once, as `chatArgv`/`ptyArgv` `pluginDir`. */
  pluginDir?: string;
  env: Record<string, string>;
}

/** What `terminal(id)` hands the `term.*` verbs for one live terminal child. */
export interface TerminalHandle {
  /** Base64 scrollback, size and keyboard holder: the body of a `pty.snapshot` event. */
  snapshot(): { data: string; cols: number; rows: number; keyboard: string | null };
  /** Each output chunk as base64 (a `pty` event); returns the unsubscribe. */
  onData(cb: (b64: string) => void): () => void;
  /** Once, with the exit reason (`ExitReason`) of the child (a `pty.exit` event); returns the unsubscribe. */
  onExit(cb: (reason: string) => void): () => void;
  /**
   * Raw input from device `by`, held until the TUI's first output frame. False while another device holds the keyboard,
   * the hold queue is full or the PTY closed. Accepted input clears a "Waiting in terminal" approval.
   */
  write(bytes: Uint8Array | string, by: string): boolean;
  /** False while another device holds the keyboard. */
  resize(cols: number, rows: number, by: string): boolean;
  /** `on`: `by` takes the keyboard (over anyone); off: releases it when `by` holds it. Returns the holder; a change sends `pty.keyboard`. */
  take(by: string, on: boolean): string | null;
  keyboardHolder(): string | null;
}

/** `relayApproval` input: one PermissionRequest hook call of a terminal child. */
export interface RelayRequest {
  toolName: string;
  input: Record<string, unknown>;
  agentId?: string;
}

/** Registry-internal state of one running terminal (PTY) child. */
export interface TermLive {
  pty: PtyProcess;
  /** Ledger-backed workers of this child. */
  workers: TerminalWorkers;
  /** Resumable workers carried in from earlier children (and boot); `lastWorkers` holds the same registry. */
  carried: WorkerRegistry;
  /** The TUI painted its first frame: raw mode is on, input may go through (spike S8). */
  ready: boolean;
  /** Input held until `ready`, and its size. */
  queue: Uint8Array[];
  queued: number;
  holder: string | null;
  /** When the holder took the keyboard or last typed (ms, the registry clock). */
  holderAt: number;
  /** A ledger `prompt` without its `stop` (or `idle_prompt`, or a quiet PTY) yet. */
  working: boolean;
  sent: boolean;
  /** A turn was kept in `rec.note` because the keyboard was held or an approval pending; sent on release or the next stop. */
  held: boolean;
  /** The pending note pasted into the hold queue; `rec.note` is cleared once that queue reaches the PTY. */
  queuedNote: string | null;
  /** Last PTY output, accepted input or ledger line (ms, the registry clock). */
  activeAt: number;
  stopReason: ExitReason | null;
  dataCbs: Set<(b64: string) => void>;
  exitCbs: Set<(reason: string) => void>;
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
  /** Who interrupted this child's turn last (`ManagerRegistry.interrupt`); unset = nothing did. */
  interruptBy?: CutBy;
  /** A user turn was written to this child (no `init` before the first one is normal). */
  sent: boolean;
  /** The first turn written to this child (before brain injection); a start that dies on a missing transcript hands it to the fresh one. */
  first?: UnansweredTurn;
  /** The owner's own messages written while another turn ran, by uuid: what he may take back (manager.takeback.ts). */
  waits?: Map<string, string>;
  /** His `/effort` and `/model` turns that have not ended, by uuid (manager.effort.ts). */
  slash?: Map<string, string>;
  /** Its first `init` was seen and `get_settings` asked. */
  effortAsked?: true;
  /** This child's workers, fed by every chat event; disposed when the child exits. */
  workers: WorkerRegistry;
  /** The message turn it runs now (manager.message.ts). */
  message?: OpenMessage;
}

/** A user turn as written to a child: `app` = not the owner's own words alone (see `deliver`). */
export interface UnansweredTurn {
  text: string;
  app: boolean;
  /** The uuid it was written under: its stored images are looked up by it when the turn is sent again. */
  uuid?: string;
  /** How many of those images (the first ones) it carried from messages before it. */
  earlierImages?: number;
  /** Which end of `text` is the message (`turnOf`), for the page only. */
  tail?: TurnTail;
}

/** What the child looked like when it ended (crash recovery classifies from it). */
export interface ExitInfo {
  openCalls: ToolUse[];
  /** The dead child's ring (events since the start of its last turn). */
  ring: Ring;
  /** A turn was running. */
  turnOpen: boolean;
  /** That turn answered another device's message (manager.message.ts): there is nothing to resume or note. */
  message?: boolean;
  /** Approvals that were pending (the registry has denied them by now). */
  pendingApprovals: number;
  /** A user turn was written to the child. */
  sent: boolean;
  /** The first turn written to the child, if any: it may never have been answered (a resume that found no conversation). */
  first?: UnansweredTurn;
  /** Set for a terminal child: it has no init event, so a missing one says nothing about its startup. */
  initSeen?: boolean;
}

/** Runs after a child exit, with the updated record. */
export type ChildExitHook = (manager: ManagerRecord, exit: Exit, info: ExitInfo) => void;

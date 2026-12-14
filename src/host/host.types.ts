import type { BrainHistoryLine, BrainView } from "../brain/brain.types.ts";
import type { Overlay } from "../policy/policy.overlays.ts";
import type { Capability, PolicyRequest } from "../policy/policy.types.ts";
import type { PermissionMode } from "../policy/policy.types.ts";
import type { Approval } from "./approvals.ts";
import type { HostAuthStatus } from "../claude/claude.auth.ts";
import type { ClaudeUpdateResult } from "./claude.update.ts";
import type { Warning } from "./health.ts";
import type { ManagerStatusView } from "./manager.types.ts";
import type { WorkerView } from "./workers.types.ts";
import type { BudgetState } from "./host.smart.types.ts";
import type { ChangesVerbs } from "./host.verbs.types.ts";
import type { ForwardView, RemotesVerbs, TunnelView } from "../nodes/nodes.view.types.ts";
import type { ConnectionVerbs } from "./connection.types.ts";
import type { TasksVerbs } from "../tasks/tasks.verbs.types.ts";
import type { Board, Card } from "../board/board.types.ts";
import type { ShellInfo } from "./shells.types.ts";

export type { TurnError } from "./connection.types.ts";

export type { BudgetLevel, BudgetState } from "./host.smart.types.ts";

export { MANAGER_NAME_MAX, type ExitReason, type ManagerRecord, type ManagerStatus } from "./manager.record.ts";
import type { ManagerRecord, ManagerStatus } from "./manager.record.ts";

/** `host/state.json` (PLAN/10 §4.2). */
export interface HostState {
  version: 1;
  managers: ManagerRecord[];
  /** projectKey -> sessionId. */
  pins: Record<string, string>;
}

/** Answer to `ping`. */
export interface PingResult {
  pid: number;
  startedAt: string;
  uptimeMs: number;
  managers: number;
  version: string;
  /** Host-level warnings (corrupt state file, leftover processes); each one's action is `health.dismiss`. */
  health?: Warning[];
  handoff?: 1; boot?: import("./host.handoff.types.ts").BootReport; // 1: `shutdown {handoff}` keeps children running; boot: what this host adopted
}

/** Agent SDK permission callback result (PLAN/10 §2.1). */
export type PermissionDecision =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };

/** Answer to `policy.request`; validation failures come back as an error reply whose message is the tool error. */
export type PolicyRequestReply = { status: "filed"; id: string; message: string } | { status: "answered"; message: string };

/**
 * `recover` modes. `new` = a fresh manager in the same cwd, pinned in place; `brain` = the same, whose first turn is a
 * takeover turn (brain summary, open tasks, last vault messages).
 */
export type RecoverHow = "vault" | "resume" | "new" | "brain";

type Empty = Record<string, never>;
type ById = { managerId: string };

/**
 * Every host socket verb (PLAN/10 §12) with its args and result. Device verbs are not here: the dashboard owns devices.
 * Errors are HTTP-like reply statuses: 400 bad args, 404 unknown id, 409 conflict, 501 verb not served by this host.
 * Payloads typed `unknown` belong to later work (brain).
 */
export interface HostVerbs extends ChangesVerbs, RemotesVerbs, ConnectionVerbs, TasksVerbs {
  ping: { args: Empty; result: PingResult };
  list: { args: Empty; result: { managers: ManagerRecord[] } };
  /** Chats a host restart would cut now (a turn, approval, open call, worker or background shell), with their running workers' names. */
  busy: { args: Empty; result: { chats: { id: string; name: string | null; workers: string[] }[] } };
  /** Continues the project's pinned manager unless `separate`; `model` is stored on a new record only. 400 bad cwd or model, 409 cap. */
  /** `division` (not with `agent`) starts that division's manager; "default" is the plain manager. */
  start: { args: { cwd: string; prompt?: string; agent?: string; division?: string; separate?: boolean; model?: string; workspace?: boolean }; result: ManagerRecord & { /** Set when a quiet manager was suspended to make room at the cap. */ note?: string } };
  /**
   * Restores and resumes a manager without a child first. 404, 409 cap. `by` = who typed it ("loopback" or a device
   * id, default "loopback"); an explicit order in `text` becomes the session's owner order.
   */
  /** `now`: the running turn is interrupted first, so the message is the next thing the manager reads. */
  send: { args: ById & { text: string; uuid: string; by?: string; imageIds?: string[]; now?: boolean }; result: { accepted: true } };
  interrupt: { args: ById; result: { accepted: true } };
  stop: { args: ById; result: ManagerRecord };
  /** Stops the child and drops the record, its pin and its MCP config. */
  forget: { args: ById; result: { forgotten: true } };
  pin: { args: ById & { pinned?: boolean }; result: ManagerRecord };
  /** Record, ring snapshot, open tool calls, pending approvals, current health warnings. */
  status: { args: ById; result: ManagerStatusView };
  /** `note` sends the crash note after a resume. 409 no vault copy (`vault`), cap. Result: the resumed or the new manager. */
  recover: { args: ById & { how: RecoverHow; note?: boolean }; result: ManagerRecord };
  /** The owner's "Checkpoint now" / "Retry": a forced checkpoint. `queued: false` with why (coalesced, no transcript yet). */
  checkpoint: { args: ById; result: { queued: boolean; reason?: string } };
  /** The connection gets a `snapshot` event, then `health` if any, then live events until it closes. */
  subscribe: { args: ById; result: { subscribed: true } };
  /** Ends this connection's subscription to one manager; closing the connection ends all of them. */
  unsubscribe: { args: ById; result: { subscribed: false } };
  /** Pending approvals; `history` = the last 100 answered ones, newest first. */
  approvals: { args: { history?: boolean }; result: { items: Approval[] } };
  "approval.request": {
    args: { sessionId: string | null; toolName: string; input: Record<string, unknown>; toolUseId?: string; agentId?: string };
    result: PermissionDecision;
  };
  /** First answer wins: 409 "already answered by <by>", 404 unknown. */
  "approval.answer": {
    args: { approvalId: string; decision: "allow" | "deny"; message?: string; answers?: Record<string, string>; response?: string; by: string; always?: boolean };
    result: Approval;
  };
  /** A manager allows or denies one of its own workers' approvals, once (setting `managerApprovals`); `managerId` is the caller's own. 409 for every refusal. */
  "approval.manager": {
    args: { managerId: string; approvalId: string; decision: "allow" | "deny"; reason: string; risk?: "low" | "medium" | "high" };
    result: Approval;
  };
  /** 400 with the tool error (also "no policy is active": the owner has to set one up). */
  "policy.request": {
    args: { managerId: string | null; changes: unknown; reason: string; blocked?: { worker?: string; tool?: string } };
    result: PolicyRequestReply;
  };
  /** Every stored request (pending + recent answered), oldest first. */
  "policy.requests.list": { args: Empty; result: { requests: PolicyRequest[] } };
  /** 404 unknown; 409 already answered; 409 "policy changed since the request" when a cell moved since filing. */
  "policy.answer": {
    args: { id: string; decision: "approve" | "temporary" | "deny"; by: string; note?: string };
    result: { status: "approved" | "denied"; request: PolicyRequest };
  };
  /** 404 for an invalid key; a project without a brain reads as empty sections. */
  "brain.get": { args: { key: string }; result: BrainView };
  /** Newest first; `limit` defaults to 50. */
  "brain.history": { args: { key: string; limit?: number }; result: { items: BrainHistoryLine[] } };
  /** Replaces every section, as the owner unless `by` names a manager. 412 stale etag, 400 over the caps. */
  "brain.put": { args: { key: string; sections: unknown; etag: string; by?: string }; result: BrainView };
  /**
   * Moves every note of worker worktree brain `from` into project `key`, keeping author, time, session and pin (new ids;
   * a near-repeat of a note already there is skipped). Two history lines; their `ts` undo each side.
   */
  "brain.merge": { args: { key: string; from: string; by?: string }; result: { moved: number; skipped: number; ts: { key: string | null; from: string | null } } };
  /** `pin`/`unpin`/`done` (open tasks only) take `id`; `undo` takes the history line's `ts`. 404 unknown id or ts, 409 nothing to undo. */
  "brain.item": { args: { key: string; id?: string; action: "pin" | "unpin" | "done" | "undo"; ts?: string; by?: string }; result: BrainView };
  /**
   * Continue an outside session here (§6.5). `resume` adopts it under its own id; `fork` branches it under a new id
   * (`forkedFrom` = `sessionId`). `cwd` defaults to the transcript's. 404 unknown session; 409 alive in `claude agents`,
   * already a host manager, cap, or a resume refused as a background session ("use Fork"); 400 bad or missing cwd.
   */
  continue: { args: { sessionId: string; mode: "resume" | "fork"; cwd?: string; workspace?: boolean }; result: ManagerRecord };
  /** Drops one host-level warning from `ping`; `dismissed: false` when none had that code. */
  "health.dismiss": { args: { code: string }; result: { dismissed: boolean } };
  /** Runs `claude update` on the binary the host spawns, re-reads its version and pushes fresh health to every manager. 409 while one runs. */
  "claude.update": { args: Record<string, never>; result: ClaudeUpdateResult };
  /** Claude Code's sign-in state as the host sees it (cached 30 s); `locked` = the host's own session cannot read the macOS keychain. */
  "claude.auth": { args: Record<string, never>; result: HostAuthStatus };
  /** The Work board of one manager (now, tasks as steps, debt, last card). 404 unknown manager. `list` rows carry its one-line summary as `board`. */
  board: { args: ById; result: Board };
  /** The manager's running background shells in full (command, cwd, expectation, progress, state). 404 unknown manager. */
  "shells.list": { args: ById; result: ShellInfo[] };
  /** The masked end (at most 16 KB) of one shell's output. 404 unknown manager or shell. */
  "shells.tail": { args: ById & { taskId: string }; result: { text: string; size: number } };
  /** Stops that one background shell (the CLI's stop_task for its id; the session keeps running). 404 unknown, 409 not a chat manager. */
  "shells.stop": { args: ById & { taskId: string; by?: string }; result: { taskId: string; stopped: true } };
  /** The Stop hook asks for the closing card: built, saved as card.json and returned. `backgroundTasks` = the hook's `background_tasks` (a terminal manager's shells). 404 unknown manager. */
  "board.close": { args: ById & { backgroundTasks?: unknown }; result: { card: Card } };
  /** The manager's background workers (Agent/Task calls), newest last. 404 unknown manager. */
  "workers.list": { args: ById; result: { workers: WorkerView[] } };
  /**
   * The owner stops, pauses or resumes one worker (`taskId`) or every running one (`all`). 400 neither or both, 404
   * unknown manager or task, 409 unsafe without `force`, the wrong state or the cap, 501 the manager runs in a terminal (not host-owned).
   * Resume on a suspended manager resumes it first, then sends the brief turn.
   */
  "workers.control": { args: ById & { taskId?: string; all?: true; action: WorkerAction; force?: boolean; by: string }; result: { results: WorkerControlResult[] } };
  /** Graceful stop: the daemon replies, then runs `onShutdown` and exits. Mutating verbs get 409 from then on. */
  shutdown: { args: { handoff?: boolean }; result: { stopping: true } }; // handoff: leave children running for the next host
  /**
   * Switches a manager between chat and terminal (`ManagerRegistry.setMode`): pending approvals are denied, a live child
   * restarts in the other mode on the same session; a suspended one only flips. 400 bad mode, 404, 409 cap, or 409
   * "manager is working; switch anyway?" mid-turn unless `force`.
   */
  mode: { args: ById & { mode: ManagerRecord["mode"]; by: string; force?: boolean }; result: ManagerRecord };
  /** The connection gets a `pty.snapshot`, then `pty` chunks until it closes. 409 no live terminal child. */
  "term.subscribe": { args: ById; result: { subscribed: true; cols: number; rows: number } };
  /** Raw keyboard bytes (base64). A refusal (another device holds the keyboard) is 409; `accepted: false` only on a full queue or a closed PTY. */
  "term.input": { args: ById & { data: string; by: string }; result: { accepted: boolean } };
  "term.resize": { args: ById & { cols: number; rows: number; by: string }; result: { ok: boolean } };
  /** `take: true` makes `by` the keyboard holder (taking it over); `false` releases it when `by` holds it. */
  "term.keyboard": { args: ById & { by: string; take: boolean }; result: { holder: string | null } };
  /** The dashboard pushes the current budget state; the host enforces it (pause at turn end, interrupt on runaway) and broadcasts a `budget` event. */
  "budget.state": { args: { state: BudgetState }; result: { accepted: true } };
  /** Sets the manager's model (applies from its next turn); `null` clears it back to the role default. 400 bad model, 404. */
  model: { args: ById & { model: string | null; by: string }; result: ManagerRecord };
  /**
   * Switches the manager to a division's manager agent on the same session, after the current turn (`switchAgent`).
   * `division` takes "backend", "backend-manager" or the name; "default" = `manager`. 404 unknown division (lists the ids) or manager, 409 budget paused.
   */
  switch: { args: ById & { division: string; by?: string }; result: { manager: ManagerRecord; outcome: "switched" | "scheduled" | "unchanged"; division: string; label: string; note: string } };
  /**
   * Switches the permission mode (default, acceptEdits, plan, auto, dontAsk; 400 otherwise, 404 unknown). A live chat child switches now
   * (`applied: "live"`, 5 s ack); with no child or no ack the mode is kept for the next start (`"next-start"`, `reason` says why).
   */
  permissionMode: { args: ById & { mode: PermissionMode; by: string; /** Required for bypassPermissions. */ confirm?: boolean }; result: { manager: ManagerRecord; applied: "live" | "next-start"; reason?: string } };
  /** Sets (null clears) the manager's display name; trimmed, 1-60 chars. 400 bad name, 404. */
  rename: { args: ById & { name: string | null; by: string }; result: ManagerRecord };
  /** A manager adds overlays (one per cap) on a worker row for a while (`host.grants.ts`). 400 outside scope or bad args, 404, 409 policy off. */
  "grants.set": { args: ById & { agentType: string; caps: Capability[]; ttlMin?: number; reason?: string }; result: { overlays: Overlay[] } };
  /** Active overlays: one manager's own with `managerId`, else every source. */
  "grants.list": { args: { managerId?: string }; result: { overlays: Overlay[] } };
  /** Revokes one overlay (`id`, 404 unknown or expired) or every one (`all`); with `managerId` only that manager's. */
  "grants.revoke": { args: { managerId?: string; id?: string; all?: true; by?: string }; result: { revoked: number } };
}

/** What the owner can do to a worker. */
export type WorkerAction = "stop" | "pause" | "resume";
/**
 * One worker's outcome of `workers.control`; `reason` says why it was refused, "via manager" for the fallback (the
 * worker is `stopping` until confirmed), or the error name for `error` (all mode only; a single control throws).
 */
export interface WorkerControlResult {
  taskId: string;
  outcome: "stopped" | "paused" | "stopping" | "resumed" | "refused" | "error";
  reason?: string;
}

export type HostVerb = keyof HostVerbs;
export type HostArgs<V extends HostVerb> = HostVerbs[V]["args"];
export type HostResult<V extends HostVerb> = HostVerbs[V]["result"];
export const HOST_VERBS = [
  "ping", "list", "busy", "start", "send", "interrupt", "stop", "forget", "pin", "status", "recover", "checkpoint", "subscribe", "unsubscribe",
  "approvals", "approval.request", "approval.answer", "approval.manager", "policy.request", "policy.requests.list", "policy.answer",
  "brain.get", "brain.history", "brain.put", "brain.item", "brain.merge", "continue", "health.dismiss", "claude.update", "claude.auth", "workers.list", "workers.control", "board", "board.close", "shells.list", "shells.tail", "shells.stop", "shutdown",
  "mode", "term.subscribe", "term.input", "term.resize", "term.keyboard", "budget.state", "model", "permissionMode", "rename", "switch", "connection.restart", "connections.usedBy", "connections.apply", "connections.use", "connections.hostEnv", "connections.importHostEnv",
  "grants.set", "grants.list", "grants.revoke", "changes.list", "changes.diff", "changes.undo", "changes.mark",
  "remotes.subscribe", "remotes.kick", "remotes.state", "tasks.list", "tasks.get", "tasks.create", "tasks.priority", "tasks.comment", "tasks.analytics", "tasks.digest",
] as const satisfies readonly HostVerb[];
/** Verbs that touch no manager or approval; while the host shuts down every other verb gets 409. */
export const SHUTDOWN_SAFE_VERBS: ReadonlySet<HostVerb> = new Set<HostVerb>([
  "ping", "list", "busy", "status", "subscribe", "unsubscribe", "approvals", "policy.requests.list", "brain.get", "brain.history", "health.dismiss", "claude.auth", "connections.usedBy", "connections.hostEnv",
  "workers.list", "board", "shells.list", "shells.tail", "shutdown", "term.subscribe", "grants.list", "changes.list", "changes.diff", "remotes.subscribe", "remotes.state",
  "tasks.list", "tasks.get", "tasks.analytics", "tasks.digest",
]);

/** A request as sent by `hostCall` (no id yet). */
export type HostCall = { [V in HostVerb]: { verb: V; args: HostArgs<V> } }[HostVerb];
/** One request line on the socket. */
export type HostRequest = { [V in HostVerb]: { id: string; verb: V; args: HostArgs<V> } }[HostVerb];

/** One reply line; `status` is HTTP-like (400, 404, 409, 413, 500, 501). */
export type HostResponse<V extends HostVerb = HostVerb> =
  | { type: "reply"; id: string; ok: true; result: HostResult<V> }
  | { type: "reply"; id: string | null; ok: false; status: number; error: string; code?: string };

/** Pushed to subscribers (mirrors the WebSocket frames of PLAN/10 §12). `ev` payloads come from `chat.events.ts`. */
export type HostEvent =
  | { type: "snapshot"; managerId: string; events: unknown[] }
  | { type: "ev"; managerId: string; ev: unknown }
  | { type: "status"; managerId: string; status: ManagerStatus; manager: ManagerRecord }
  | { type: "approval"; managerId: string; approval: unknown }
  /** `kind: "policy"` = a policy request was answered (`approvalId` is the request id). */
  | { type: "resolved"; managerId: string; approvalId: string; decision: string; by: string; kind?: "approval" | "policy" }
  /** Broadcast to every subscriber: pending policy requests. */
  | { type: "inbox"; count: number }
  | { type: "health"; managerId: string; health: Warning[] }
  /** Terminal output (base64), from `terminal(id).onData`; never sent through `RegistryDeps.onEvent`. */
  | { type: "pty"; managerId: string; data: string }
  /** Scrollback (base64) for a new terminal viewer: `{ type, managerId, ...terminal(id).snapshot() }`. */
  | { type: "pty.snapshot"; managerId: string; data: string; cols: number; rows: number; keyboard: string | null }
  /** The terminal child ended (`ExitReason`), from `terminal(id).onExit`; never sent through `RegistryDeps.onEvent`. */
  | { type: "pty.exit"; managerId: string; reason: string }
  /** The keyboard holder changed; the registry sends it through `RegistryDeps.onEvent` (the manager's subscribers). */
  | { type: "pty.keyboard"; managerId: string; holder: string | null }
  /** Broadcast to every subscriber after each `budget.state`. */
  | { type: "budget"; state: BudgetState }
  /** Broadcast to every subscriber: a manager's grants changed (set, revoke, forget). Expiry sends none: an expired grant just stops applying. */
  | { type: "grants"; managerId: string }
  /** To `remotes.subscribe` connections only: every tunnel, at once and on change. */
  | { type: "remotes"; remotes: TunnelView[]; forwards?: ForwardView[] };

/** Any line the host writes. */
export type HostWireMessage = HostResponse | { type: "event"; event: HostEvent };

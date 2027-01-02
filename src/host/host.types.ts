import type { AttachmentRef } from "../attachments/attachments.types.ts";
import type { Overlay } from "../policy/policy.overlays.ts";
import type { Capability, PolicyRequest } from "../policy/policy.types.ts";
import type { PermissionMode } from "../policy/policy.types.ts";
import type { Approval } from "./approvals.ts";
import type { HostAuthStatus } from "../claude/claude.auth.ts";
import type { ClaudeUpdateResult } from "./claude.update.ts";
import type { ClaudeStatus } from "./claude.version.host.ts";
import type { Warning } from "./health.ts";
import type { ManagerStatusView } from "./manager.types.ts";
import type { WorkerView } from "./workers.types.ts";
import type { BudgetState } from "./host.smart.types.ts";
import type { BrowserVerbs, ChangesVerbs, FsVerbs, JobsVerbs, MessagesVerbs, PeopleVerbs, SleepVerbs, SoundVerbs } from "./host.verbs.types.ts";
import type { BrainVerbs } from "./brain.verbs.types.ts";
export type { BrainVerbs } from "./brain.verbs.types.ts";
import type { RemotesVerbs } from "../nodes/nodes.view.types.ts";
import type { ConnectionVerbs } from "./connection.types.ts";
import type { RequestsVerbs, TasksVerbs } from "../tasks/tasks.verbs.types.ts";
import { NEEDS_VERBS, type NeedsVerbs } from "../needs/needs.types.ts";
import { SINCE_VERBS, type SinceVerbs } from "../since/since.types.ts";
import { HABITS_VERBS, type HabitsVerbs } from "../habits/habits.types.ts";
import type { NotesVerbs } from "../notes/notes.types.ts";
import { REC_VERBS, type RecordingVerbs } from "../notes/notes.rec.types.ts";
import type { Board, Card } from "../board/board.types.ts";
import type { ShellInfo } from "./shells.types.ts";
import { TELEGRAM_VERBS, type TelegramVerbs } from "../telegram/telegram.verbs.types.ts";
import { VOICE_VERBS, type VoiceVerbs } from "../voice/voice.verbs.types.ts";
import { SHOW_VERBS } from "./drive.types.ts";
import type { ShowVerbs } from "./host.show.ts";
import type { ToolsVerbs } from "../toolbox/toolbox.host.types.ts";
import { RETHINK_VERBS, type RethinkVerbs } from "../rethink/rethink.verbs.ts";

export type { TurnError } from "./connection.types.ts";
export type { HostEvent } from "./host.event.types.ts";
import type { HostEvent } from "./host.event.types.ts";

export type { BudgetLevel, BudgetState } from "./host.smart.types.ts";

export { MANAGER_NAME_MAX, suspendedSince, type CutBy, type ExitReason, type ManagerRecord, type ManagerStatus, type StopSource } from "./manager.record.ts";
import type { ManagerRecord } from "./manager.record.ts";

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
 * takeover turn (brain summary, open tasks, last vault messages). `next` = a full chat goes on in a new one, which takes its open
 * requests, questions and unread messages along (chat.next.ts); 409 while it works.
 */
export type RecoverHow = "vault" | "resume" | "new" | "brain" | "next";

type Empty = Record<string, never>;
type ById = { managerId: string };

/**
 * Every host socket verb (PLAN/10 §12) with its args and result. Device verbs are not here: the dashboard owns devices.
 * Errors are HTTP-like reply statuses: 400 bad args, 404 unknown id, 409 conflict, 501 verb not served by this host.
 * Payloads typed `unknown` belong to later work (brain).
 */
export interface HostVerbs extends BrainVerbs, ChangesVerbs, RemotesVerbs, ConnectionVerbs, TasksVerbs, RequestsVerbs, NeedsVerbs, SinceVerbs, HabitsVerbs, NotesVerbs, RecordingVerbs, TelegramVerbs, VoiceVerbs, ShowVerbs, CentralVerbs, BrowserVerbs, SleepVerbs, SoundVerbs, FsVerbs, JobsVerbs, PeopleVerbs, ToolsVerbs, RethinkVerbs, MessagesVerbs {
  ping: { args: Empty; result: PingResult };
  list: { args: Empty; result: { managers: ManagerRecord[] } };
  /** Chats a host restart would cut now (a turn, approval, open call, worker or background shell), with their running workers' names. */
  busy: { args: Empty; result: { chats: { id: string; name: string | null; workers: string[] }[] } };
  /** Continues the project's pinned manager unless `separate`; `model` is stored on a new record only. 400 bad cwd or model, 409 cap. */
  /** `division` (not with `agent`) starts that division's manager; "default" is the plain manager. */
  start: { args: { cwd: string; prompt?: string; agent?: string; division?: string; separate?: boolean; model?: string; workspace?: boolean; /** An owner channel sent it: may try an exhausted connection. */ owner?: boolean }; result: ManagerRecord & { /** Set when a quiet manager was suspended to make room at the cap. */ note?: string } };
  /**
   * Restores and resumes a manager without a child first. 404, 409 cap. `by` = who typed it ("loopback" or a device
   * id, default "loopback"); an explicit order in `text` becomes the session's owner order.
   */
  /** `now`: the running turn is interrupted first, so the message is the next thing the manager reads. */
  send: { args: ById & { text: string; uuid: string; by?: string; imageIds?: string[]; now?: boolean; /** An owner channel sent it: may try an exhausted connection. */ owner?: boolean }; result: { accepted: true; /** Refs of the stored images, for the sender's bubble. */ images?: AttachmentRef[] } };
  /** The owner takes back his message `uuid` while it waits for its turn; false = it was read, or nobody can say it was not: it stays. */
  takeBack: { args: ById & { uuid: string }; result: { takenBack: boolean } };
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
  /** The connection gets a `snapshot` event, then `health` if any, then live events until it closes. `quiet`: nobody looks at the chat through it, so notifications still go out. */
  subscribe: { args: ById & { quiet?: boolean }; result: { subscribed: true } };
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
  /**
   * Continue an outside session here (§6.5). `resume` adopts it under its own id; `fork` branches it under a new id
   * (`forkedFrom` = `sessionId`). `cwd` defaults to the transcript's. 404 unknown session; 409 alive in `claude agents`,
   * already a host manager, cap, or a resume refused as a background session ("use Fork"); 400 bad or missing cwd.
   */
  continue: { args: { sessionId: string; mode: "resume" | "fork"; cwd?: string; workspace?: boolean }; result: ManagerRecord };
  /** Drops one host-level warning from `ping`; `dismissed: false` when none had that code. */
  "health.dismiss": { args: { code: string }; result: { dismissed: boolean } };
  /** The plugins changed: each open chat gets `/reload-plugins` in a turn of its own, at once when at rest (`sent`), else once it is (`later`). */
  "claude.plugins.reload": { args: Record<string, never>; result: { sent: number; later: number } };
  /** Runs `claude update` on the binary the host spawns, re-reads its version and pushes fresh health to every manager. 409 while one runs. */
  "claude.update": { args: Record<string, never>; result: ClaudeUpdateResult };
  /** Re-reads the path and version of the binary the host spawns and every other install now (Re-check), and pushes fresh health. */
  "claude.recheck": { args: Record<string, never>; result: ClaudeStatus };
  /** Undo of "the newest Claude Code runs": PATH's runs again from now on. */
  "claude.newest.undo": { args: Record<string, never>; result: ClaudeStatus };
  /** The host's last Claude Code check: path, version, when, why it failed, the tested-versions row and every install. */
  "claude.status": { args: Record<string, never>; result: ClaudeStatus };
  /** Claude Code's sign-in state as the host sees it (cached 30 s); `locked` = the host's own session cannot read the macOS keychain. */
  "claude.auth": { args: Record<string, never>; result: HostAuthStatus };
  /** The Work board of one manager (now, tasks as steps, debt, last card). 404 unknown manager. `list` rows carry its one-line summary as `board`. */
  board: { args: ById; result: Board };
  /** The manager's running background shells in full (command, cwd, expectation, progress, state). 404 unknown manager. */
  "shells.list": { args: ById; result: ShellInfo[] };
  /** The masked end (at most 16 KB) of one shell's output. 404 unknown manager or shell. */
  "shells.tail": { args: ById & { taskId: string }; result: { text: string; size: number } };
  /** Removes that one shell's row (a finished or stale one) from the list; the process is not touched. 404 unknown manager or shell. */
  "shells.dismiss": { args: ById & { taskId: string; by?: string }; result: { taskId: string; dismissed: true } };
  /** Stops that one background shell (the CLI's stop_task for its id; the session keeps running). 404 unknown, 409 not a chat manager. */
  "shells.stop": { args: ById & { taskId: string; by?: string }; result: { taskId: string; stopped: true } };
  /** The Stop hook asks for the closing card: built, saved as card.json and returned. `backgroundTasks` = the hook's `background_tasks` (a terminal manager's shells); `asks` = questions to the owner found in the reply's own words. 404 unknown manager. */
  "board.close": { args: ById & { backgroundTasks?: unknown; asks?: { text: string; recommend?: string }[] }; result: { card: Card } };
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
  /** Sets how hard Claude thinks (`ROLE_EFFORTS`); `null` = its own default. `applied`: a live chat took it now, else at its next start. 400 bad level, 404. */
  effort: { args: ById & { effort: string | null; by: string }; result: { manager: ManagerRecord; applied: "live" | "next-start" } };
  /**
   * Switches the manager to a division's manager agent on the same session, after the current turn (`switchAgent`).
   * `division` takes "backend", "backend-manager" or the name; "default" = `manager`. 404 unknown division (lists the ids) or manager, 409 budget paused.
   */
  switch: { args: ById & { division: string; by?: string }; result: { manager: ManagerRecord; outcome: "switched" | "scheduled" | "unchanged"; division: string; label: string; note: string } };
  /**
   * Switches the permission mode (default, acceptEdits, plan, auto, dontAsk; 400 otherwise, 404 unknown). A live chat child switches now
   * (`applied: "live"`, 5 s ack); with no child or no ack the mode is kept for the next start (`"next-start"`, `reason` says why).
   */
  permissionMode: { args: ById & { mode: PermissionMode; by: string; /** Required for bypassPermissions. */ confirm?: boolean; /** bypassPermissions for the current request only: the host puts the mode before it back (task.mode.ts). */ task?: true }; result: { manager: ManagerRecord; applied: "live" | "next-start"; reason?: string } };
  /** Sets (null clears) the manager's display name; trimmed, 1-60 chars. 400 bad name, 404. */
  rename: { args: ById & { name: string | null; by: string; /** false = an agent named it: a replaceable title, not the owner's rename. */ owner?: boolean }; result: ManagerRecord };
  /** Sets the manager's call name (2-24 of a-z, 0-9, "-"; unique on this device, else 409); null picks a new animal. 400 bad name, 404. */
  callname: { args: ById & { name: string | null; by: string }; result: ManagerRecord };
  /** Saves a chat title the dashboard resolved (server/chat.title.ts); never empty or lower-ranked, except `dropPrompt` replacing a prompt title. Logged with `by`. 400, 404. */
  title: { args: ById & { title: string; rank: 2 | 3 | 4; dropPrompt?: true; by?: string }; result: ManagerRecord };
  /** A manager adds overlays (one per cap) on a worker row for a while (`host.grants.ts`). 400 outside scope or bad args, 404, 409 policy off. */
  "grants.set": { args: ById & { agentType: string; caps: Capability[]; ttlMin?: number; reason?: string }; result: { overlays: Overlay[] } };
  /** Active overlays: one manager's own with `managerId`, else every source. */
  "grants.list": { args: { managerId?: string }; result: { overlays: Overlay[] } };
  /** Revokes one overlay (`id`, 404 unknown or expired) or every one (`all`); with `managerId` only that manager's. */
  "grants.revoke": { args: { managerId?: string; id?: string; all?: true; by?: string }; result: { revoked: number } };
}

/** T-854 one project in `central.overview`; every text is masked and kept to one short line. */
export interface CentralProject {
  /** The project folder name. */
  project: string;
  projectKey: string;
  cwd: string;
  /** Its pinned (else most recently active) manager; null when none runs yet. */
  manager: { id: string; label: string; status: ManagerRecord["status"]; lastActivity: string | null } | null;
  openTasks: number;
  /** The most urgent open tasks, "T-12 [in_progress] title". */
  topTasks: string[];
  /** Its latest news lines (reports and held-back Telegram items), newest first. */
  reports: string[];
  /** Brain headlines: pinned notes first, then the newest. */
  notes: string[];
}
/** #490 one piece of work Central handed out (central.handoffs.ts). */
export interface CentralHandoff {
  id: number; at: number; project: string; managerId: string;
  /** Masked, at most 140 characters: the owner's words, else Central's brief. */
  text: string;
  delivered: "turn" | "note" | "held";
  /** The tasks its owner requests were filed as. */
  tasks: { id: number; status: string }[];
  /** The manager's last report since, when this is its latest handoff. */
  report: { kind: string; title: string; at: number } | null;
}
/** #508 What became of one news item (central.news.ts). "waiting" goes out in the next bundle. */
export type CentralNewsState = "direct" | "waiting" | "bundled" | "held";
/** Why it is in that state; the last four say why it went direct. */
export type CentralNewsReason = "waiting" | "central" | "off" | "own" | "stale" | "failed" | "settled" | "ask" | "emergency" | "answer" | "order";
export interface CentralNews {
  id: number; at: number; projectKey: string; project: string; managerId: string; kind: string;
  /** Masked, at most 500 characters. */
  text: string;
  state: CentralNewsState;
  reason: CentralNewsReason | null;
  /** When its bundle went out. */
  sentAt: number | null;
}
export interface CentralOverview {
  projects: CentralProject[];
  /** Newest 100, waiting ones first; only in the owner's answer (no `managerId`). */
  news?: CentralNews[];
  /** Projects left out by the cap. */
  more: number;
  /** Newest first; only in the owner's answer (no `managerId`). */
  handoffs?: CentralHandoff[];
}

/** T-854 Central: the owner's cross-project agent (central.ts). `managerId` is the caller; Central-only verbs refuse anyone else with 409. */
export interface CentralVerbs {
  /** Finds the Central or starts it (agent "central", its own folder, workspace, pinned). Idempotent. */
  "central.ensure": { args: { by: string }; result: ManagerRecord };
  /** Central routes owner requests (its inbox rows, moved) and an optional brief to a project's manager, started when none is pinned. 400, 404 unknown project, 409 ambiguous or not Central. */
  "central.delegate": { args: { managerId: string; project: string; inbox?: number[]; brief?: string }; result: { managerId: string; label: string; moved: number; delivered: "turn" | "note" | "held" } };
  /** A project manager reports up: ask, blocker and alert wake Central (capped per hour), the rest wait as a note. 409 when no Central exists or Central calls it. */
  "central.report": { args: { managerId: string; kind: string; title: string; body?: string }; result: { delivered: "turn" | "note" | "held" } };
  /** Every project on this host for Central (or the owner, no `managerId`): manager, open tasks, last reports, brain headlines; capped and masked. */
  "central.overview": { args: { managerId?: string }; result: CentralOverview };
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
  "ping", "list", "busy", "start", "send", "takeBack", "interrupt", "stop", "forget", "pin", "status", "recover", "checkpoint", "subscribe", "unsubscribe",
  "approvals", "approval.request", "approval.answer", "approval.manager", "policy.request", "policy.requests.list", "policy.answer",
  "brain.get", "brain.history", "brain.put", "brain.item", "brain.merge", "continue", "health.dismiss", "claude.plugins.reload", "claude.newest.undo", "claude.update", "claude.recheck", "claude.status", "claude.auth", "workers.list", "workers.control", "board", "board.close", "shells.list", "shells.tail", "shells.stop", "shells.dismiss", "shutdown",
  "mode", "term.subscribe", "term.input", "term.resize", "term.keyboard", "budget.state", "model", "effort", "permissionMode", "rename", "callname", "title", "switch", "connection.restart", "connections.usedBy", "connections.apply", "connections.use", "connections.hostEnv", "connections.importHostEnv", "connections.checked", "connections.look",
  "grants.set", "grants.list", "grants.revoke", "changes.list", "changes.diff", "changes.undo", "changes.mark",
  "remotes.subscribe", "remotes.kick", "remotes.state", "tasks.list", "tasks.get", "tasks.create", "tasks.priority", "tasks.status", "tasks.assign", "tasks.comment", "tasks.analytics", "tasks.digest",
  "tasks.capture", "tasks.inbox", "tasks.byMessage", "tasks.usual", "tasks.requests", "tasks.request", "tasks.timeline", "tasks.timeline.projects", "tasks.file", "tasks.doc.new", "tasks.doc.promote", "tasks.doc.close", "tasks.close", "tasks.decide", "tasks.rename", "tasks.proof.add", "tasks.hanging",
  "notes.list", "notes.get", "notes.create", "notes.update", "notes.trash", "notes.restore", "notes.versions", "notes.version.restore", "notes.image",
  "notes.item.task", "notes.decision.brain", "notes.summarise", "notes.promote", "notes.voice.add", ...REC_VERBS,
  "browser.needsYou", "sleep.changed", "sound.rang", "fs.areas", "fs.probe", "jobs.kick", "people.kick", "messages.follow", "messages.give", "messages.others", "central.ensure", "central.delegate", "central.report", "central.overview",
  "tools.run", "tools.test", "tools.propose", "tools.review", "tools.need", "tools.owner",
  ...NEEDS_VERBS, ...SINCE_VERBS, ...HABITS_VERBS, ...TELEGRAM_VERBS, ...VOICE_VERBS, ...SHOW_VERBS, ...RETHINK_VERBS,
] as const satisfies readonly HostVerb[];
/** Verbs that touch no manager or approval; while the host shuts down every other verb gets 409. */
export const SHUTDOWN_SAFE_VERBS: ReadonlySet<HostVerb> = new Set<HostVerb>([
  "ping", "list", "busy", "status", "subscribe", "unsubscribe", "approvals", "policy.requests.list", "brain.get", "brain.history", "health.dismiss", "claude.auth", "claude.status", "connections.usedBy", "connections.hostEnv", "connections.look",
  "workers.list", "board", "shells.list", "shells.tail", "shutdown", "term.subscribe", "grants.list", "changes.list", "changes.diff", "remotes.subscribe", "remotes.state",
  "tasks.list", "tasks.get", "tasks.hanging", "tasks.analytics", "tasks.digest", "tasks.byMessage", "tasks.usual", "tasks.requests", "tasks.request", "tasks.timeline", "tasks.timeline.projects", "needs.list", "questions.list", "since.get", "since.now", "habits.get", "habits.rules", "telegram.status", "telegram.history", "sleep.changed", "sound.rang", "fs.areas", "voice.status", "rethink.check", "rethink.new", "rethink.list",
]);

/** A request as sent by `hostCall` (no id yet). */
export type HostCall = { [V in HostVerb]: { verb: V; args: HostArgs<V> } }[HostVerb];
/** One request line on the socket. */
export type HostRequest = { [V in HostVerb]: { id: string; verb: V; args: HostArgs<V> } }[HostVerb];

/** One reply line; `status` is HTTP-like (400, 404, 409, 413, 500, 501). */
export type HostResponse<V extends HostVerb = HostVerb> =
  | { type: "reply"; id: string; ok: true; result: HostResult<V> }
  | { type: "reply"; id: string | null; ok: false; status: number; error: string; code?: string };

/** Any line the host writes. */
export type HostWireMessage = HostResponse | { type: "event"; event: HostEvent };

import type { ConnEntry, ConnErrorClass, ConnSwitchEvent, ConnTestResult, ConnTold, ConnUsedBy, Fingerprint } from "../claude/connections.types.ts";
import type { HostEnvFound } from "./connection.hostenv.ts";
import type { ConnectionsPort } from "./connections.port.ts";
import type { ResumeTimers } from "./crash.resume.ts";
import type { ManagerRecord } from "./manager.record.ts";
import type { ManagerRegistry } from "./manager.registry.ts";

// Host-side shapes of the Claude connections (connection.failover.ts, manager.connection.ts): the turn result a manager
// record carries and the connection verbs. `HostVerbs` extends `ConnectionVerbs`, so they are in `HOST_VERBS` like the rest.

/** What failed a turn: a connection class, a host cut, or what turn.error.classify.ts read from the turn's result, events and exit. */
export type TurnErrorClass = ConnErrorClass | "interrupted" | "api" | "overloaded" | "context" | "tool" | "hook" | "exit" | "stream";

/** What happens after a failed turn: the host sent it again by itself, the owner acts, or nothing is needed. */
export type TurnErrorNext = "retried" | "owner" | "ignore";

/** The one automatic resend of a failed turn: when it was sent and how it went. */
/** `unknown`: the resend's own result never came back (another turn ended first, or none within RETRY_RESULT_MAX_MS). */
export interface TurnRetry { at: string; outcome: "running" | "ok" | "failed" | "unknown" }

/**
 * Why a manager's last turn failed. `retrying`: the host is switching connection and runs the turn again by itself.
 * `interrupted`: the host cut the turn mid-work (budget, send-now, a host rule); no person rejected anything.
 * `raw`: what Claude Code really reported (result text, API error, stderr tail, exit), redacted and capped; `retry`: the
 * automatic resend, null when none ran. Both stay with the record (host state file), so they survive a host restart.
 */
export interface TurnError {
  class: TurnErrorClass; message: string; at: string; retrying?: boolean; next?: TurnErrorNext; retry?: TurnRetry | null; raw?: string;
  /** Name of the connection the turn failed on; the chat may be on another one by the time this is read. */
  conn?: string;
  /** The principal already got the node alert for an unknown failure since the last good turn (carried by later failures). */
  alerted?: true;
}

export interface ConnectionVerbs {
  /** Restarts the child on the same session once quiet, so it picks the connection again ("Restart when idle", "Restart with <next>"). */
  "connection.restart": { args: { managerId: string }; result: { outcome: "restarted" | "pending" | "none" } };
  /** Which managers and workers use each listed connection, and the one the next spawn would use (`host`), by entry id. */
  "connections.usedBy": { args: Record<string, never>; result: { usedBy: Record<string, ConnUsedBy> } };
  /**
   * Asks the proxy how much is used, now, about the chat's own connection (`inUse`), else the one the next chat starts on.
   * `id` null: no list entry (an empty list, or a settings file or the host env decides). Unknown ids read as no chat.
   */
  "connections.look": { args: { managerId?: string }; result: { id: string | null; inUse: boolean; told: ConnTold } };
  /** The saved list or the current pick changed (owner save, pick, restore): quiet sessions on another connection restart now, busy ones after their turn. */
  "connections.apply": { args: Record<string, never>; result: { restarted: number; pending: number } };
  /** The owner's pick by id or name: sticky current, hot swap, history line and notification. 404 unknown, 409 rejected. */
  "connections.use": { args: { id: string }; result: { event: ConnSwitchEvent; restarted: number; pending: number } };
  /** Credentials in the host's own env that no listed entry carries (chats ignore them): name, fingerprint, base URL host. Never a value. */
  "connections.hostEnv": { args: Record<string, never>; result: { found: HostEnvFound[] } };
  /** The owner's "Move to Connections": a list entry from the host env's token. 409 none, API key only, or already listed. */
  "connections.importHostEnv": { args: Record<string, never>; result: { id: string; name: string; fp: Fingerprint } };
  /** The owner's Test (or Switch now's check) ran one real call on entry `id`: its result is recorded; ok clears its exhausted mark. 404 unknown. */
  "connections.checked": { args: { id: string; ok: boolean; errorClass: ConnErrorClass | null }; result: { recorded: true } };
}

/** What ConnectionFailover (connection.failover.ts) needs from the registry. */
export type FailoverRegistry = Pick<ManagerRegistry, "list" | "stop" | "stopWhenQuiet" | "recordExit" | "sendNote" | "resendTurn" | "lastTurnUuid" | "workerControl" | "noteTurn" | "childStderr">;

export interface FailoverDeps {
  registry: FailoverRegistry;
  port: ConnectionsPort;
  /** Runs the notify command with kind "connection" (always, also while the owner watches). */
  notify: (title: string) => void;
  log: (line: string) => void;
  /** Defaults to `announce` (history line, notification, node report). */
  announce?: (ev: ConnSwitchEvent) => void;
  now?: () => number;
  timers?: ResumeTimers;
  /** 0 <= x < 1, for the jitter; defaults to Math.random. */
  random?: () => number;
  /** The pause before a failed turn is sent again once; defaults to TURN_RETRY_DELAY_MS (connection.turns.ts). */
  retryDelayMs?: number;
  /** For an unknown turn failure: nobody at the machine, and the node report (defaults: crash.cut.ts). */
  unattended?: (rec: ManagerRecord) => boolean;
  report?: (title: string, body: string, managerId: string) => boolean;
  /** One cheap real call through `entry` (connection.check.ts testConnection) before a 401/403 marks it; none = mark at once. */
  probe?: (entry: ConnEntry, signal: AbortSignal) => Promise<ConnTestResult>;
  /** Extra entry ids a chat must not switch to, merged with its model blocks (vision caps: `connection.caps.ts`). */
  extraAvoid?: (id: string) => string[];
}

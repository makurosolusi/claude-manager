import type { ConnErrorClass, ConnSwitchEvent, ConnUsedBy, Fingerprint } from "../claude/connections.types.ts";
import type { HostEnvFound } from "./connection.hostenv.ts";
import type { ConnectionsPort } from "./connections.port.ts";
import type { ResumeTimers } from "./crash.resume.ts";
import type { ManagerRegistry } from "./manager.registry.ts";

// Host-side shapes of the Claude connections (connection.failover.ts, manager.connection.ts): the turn result a manager
// record carries and the connection verbs. `HostVerbs` extends `ConnectionVerbs`, so they are in `HOST_VERBS` like the rest.

/**
 * Why a manager's last turn failed. `retrying`: the host is switching connection and runs the turn again by itself.
 * `interrupted`: the host cut the turn mid-work (budget, send-now, a host rule); no person rejected anything.
 */
export interface TurnError { class: ConnErrorClass | "interrupted"; message: string; at: string; retrying?: boolean }

export interface ConnectionVerbs {
  /** Restarts the child on the same session once quiet, so it picks the connection again ("Restart when idle", "Restart with <next>"). */
  "connection.restart": { args: { managerId: string }; result: { outcome: "restarted" | "pending" | "none" } };
  /** Which managers and workers use each listed connection, and the one the next spawn would use (`host`), by entry id. */
  "connections.usedBy": { args: Record<string, never>; result: { usedBy: Record<string, ConnUsedBy> } };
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
export type FailoverRegistry = Pick<ManagerRegistry, "list" | "stop" | "recordExit" | "sendNote" | "resendTurn" | "lastTurnUuid" | "workerControl" | "noteTurn">;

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
}

import type { ConnErrorClass, ConnSwitchEvent, ConnUsedBy } from "../claude/connections.types.ts";

// Host-side shapes of the Claude connections (connection.failover.ts, manager.connection.ts): the turn result a manager
// record carries and the connection verbs. `HostVerbs` extends `ConnectionVerbs`, so they are in `HOST_VERBS` like the rest.

/** Why a manager's last turn failed. `retrying`: the host is switching connection and runs the turn again by itself. */
export interface TurnError { class: ConnErrorClass; message: string; at: string; retrying?: boolean }

export interface ConnectionVerbs {
  /** Restarts the child on the same session once quiet, so it picks the connection again ("Restart when idle", "Restart with <next>"). */
  "connection.restart": { args: { managerId: string }; result: { outcome: "restarted" | "pending" | "none" } };
  /** Which managers and workers use each listed connection, and the one the next spawn would use (`host`), by entry id. */
  "connections.usedBy": { args: Record<string, never>; result: { usedBy: Record<string, ConnUsedBy> } };
  /** The saved list or the current pick changed (owner save, pick, restore): quiet sessions on another connection restart now, busy ones after their turn. */
  "connections.apply": { args: Record<string, never>; result: { restarted: number; pending: number } };
  /** The owner's pick by id or name: sticky current, hot swap, history line and notification. 404 unknown, 409 rejected. */
  "connections.use": { args: { id: string }; result: { event: ConnSwitchEvent; restarted: number; pending: number } };
}

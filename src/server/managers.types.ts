import type { Warning } from "../host/health.ts";
import type { HostEvent, ManagerRecord } from "../host/host.types.ts";
import type { OutsideSession } from "../managers/outside.sessions.ts";

// REST and WebSocket contract of /api/managers* and /api/approvals* (PLAN/10 §12).

/** One manager as the list shows it (the host record, status included). */
export type ManagerRow = ManagerRecord;

/** GET /api/managers. `max` is `hostMaxManagers`. */
export interface ManagersList {
  managers: ManagerRow[];
  others: OutsideSession[];
  max: number;
  /** Host-level warnings from `ping` (state-corrupt, orphans-stopped); each is dismissed with POST /api/managers/host/dismiss. */
  hostHealth?: Warning[];
  /** The owner ran `host stop`; the UI shows "Host stopped by you" and never auto-starts. */
  hostStoppedByOwner?: true;
}

/** Where the UI sends the owner for a health action the host can't run (§7.5): a dashboard route or a CLI hint. */
export type HealthLink = { href: string } | { cli: string };

/** A health warning; `link` is set when `primaryAction.verb` is not a host verb. */
export type HealthItem = Warning & { link?: HealthLink };

/** GET /api/managers/:id: the host's status view with health links added. */
export interface ManagerDetail {
  manager: ManagerRow;
  events: unknown[];
  openCalls: unknown[];
  approvals: unknown[];
  health: HealthItem[];
  /** `crashMaxResumes`, the M of the chat's "Restarted after crash · N/M". */
  crashMax: number;
}

/** 503 body when the host can't be reached; the UI's one button calls POST /api/managers/host. */
export interface HostDownBody {
  error: string;
  action: "start-host";
  hostStoppedByOwner?: true;
}

/** Client → server WebSocket frames. `sub`/`unsub` also accept the long names. */
export type ClientFrame =
  | { type: "hello"; token?: string | null }
  | { type: "sub" | "subscribe"; id: string }
  | { type: "unsub" | "unsubscribe"; id: string }
  | { type: "ping" };

/** Server → client frames: every HostEvent as is, plus these. */
export type ServerFrame =
  | HostEvent
  | { type: "health"; managerId: string; health: HealthItem[] }
  | { type: "ready" }
  | { type: "pong" }
  | { type: "revoked" }
  | { type: "error"; managerId?: string; status?: number; error: string };

/** WebSocket close codes (§12). */
export const WS_CLOSE = { badHello: 4401, revoked: 4403, tooSlow: 4408 } as const;

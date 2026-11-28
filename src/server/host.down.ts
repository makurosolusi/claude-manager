import { isStoppedByOwner } from "../host/host.ensure.ts";
import type { HostDownBody } from "./managers.types.ts";

// The one host-down answer, shared by every /api module. No import back to dashboard.api (it would cycle through api.routes).

const HTTP_UNAVAILABLE = 503;

/** `{ hostStoppedByOwner: true }` while the owner's `host stop` marker exists, else nothing (spread into a body). */
export const stoppedFlag = (): { hostStoppedByOwner?: true } => (isStoppedByOwner() ? { hostStoppedByOwner: true } : {});

/** The 503 body + status for an unreachable host: `action: "start-host"`, plus `hostStoppedByOwner` after `host stop`. */
export const hostDownResponse = (message: string): Response =>
  Response.json({ error: message, action: "start-host", ...stoppedFlag() } satisfies HostDownBody, { status: HTTP_UNAVAILABLE });

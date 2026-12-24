import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { appendAudit } from "../commands/hook.audit.ts";
import type { Caller } from "../control/control.caller.ts";
import { HostCallError, HostDownError } from "../host/host.client.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";
import { callerOfRequest } from "./access.guard.ts";
import { isLocal } from "./claude.auth.api.ts";
import { hostDownResponse } from "./host.down.ts";
import { errorResponse } from "./policy.api.ts";
import { isTunnelRequest } from "./write.guard.ts";

// What every Telegram route shares: where the owner may call from, how long a host call may take, and host errors as HTTP.

/**
 * getMe and sendMessage run inside the host with their own 10 s timeout, and pairing or token changes first warn the paired
 * owner (up to CHANGE_NOTICE_MS); the socket call waits longer than either, so the page never reports a failure for a change
 * the host still makes.
 */
export const TELEGRAM_CALL_TIMEOUT_MS = 15_000;
/**
 * Seconds a /api/telegram request may stay quiet. Bun cuts a request after 10 s of silence (checked at runtime: "timed
 * out a request after 10 seconds"), shorter than TELEGRAM_CALL_TIMEOUT_MS; the remotes link routes wait up to 60 s.
 */
export const TELEGRAM_IDLE_S = 90;
const FORBIDDEN = 403;
const TELEGRAM_PREFIX = "/api/telegram";

/** Gives a /api/telegram request TELEGRAM_IDLE_S before Bun cuts it; other paths are left alone. */
export function extendTelegramIdle(path: string, req: Request, server: { timeout(req: Request, seconds: number): void }): void {
  if (path === TELEGRAM_PREFIX || path.startsWith(`${TELEGRAM_PREFIX}/`)) server.timeout(req, TELEGRAM_IDLE_S);
}

/** The owner clicking in the dashboard page. */
export const OWNER_PAGE: Caller = { agent: false, id: null, by: "dashboard" };

/** This computer, or the owner's browser through their own ssh tunnel. */
export const ownerPlace = (req: Request, port: number) => isLocal(req, new URL(req.url), port) || isTunnelRequest(req);
/**
 * The close-apps switch loosens protection, so only the page on this very computer writes it: no agent, phone or tunnel.
 * (A tunnel on the same port number looks like this computer: nothing here can tell them apart.)
 */
export const mayWriteCloseApps = (req: Request, port: number): boolean => !callerOfRequest(req) && isLocal(req, new URL(req.url), port);
/** One audit line for the close-apps switch: a change made ("allow") or a try refused ("error"). */
export function auditCloseApps(caller: Caller, rule: string, decision: "allow" | "error"): void {
  let failure: string | null;
  try {
    mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
    failure = appendAudit({ ts: new Date().toISOString(), session_id: caller.id, agent_id: null, role: caller.by, tool: "claude-manager", cap: null, decision, rule, mode: null });
  } catch (err) {
    failure = `audit append failed for ${rule} (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
  if (failure) console.error(`claude-manager: ${failure}`);
}
export const closeAppsLocalOnly = () => Response.json({ error: "Turn closing apps from Telegram on or off on the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
export const localOnly = () => Response.json({ error: "Set up Telegram on the computer that runs claude-manager (or through your own ssh tunnel)", code: "local-only" }, { status: FORBIDDEN });

/** Host errors as HTTP; `secret` (the pasted token) is cut out of any message before it is answered. */
export function hostFailure(err: unknown, what: string, secret?: string): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) {
    const msg = secret ? err.message.replaceAll(secret, "[token]") : err.message;
    return Response.json({ error: msg, ...(err.code ? { code: err.code } : {}) }, { status: err.status });
  }
  return errorResponse(err, what);
}

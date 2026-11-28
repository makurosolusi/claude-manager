import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { liveSessions } from "../db/dashboard.repository.ts";
import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import { clearStoppedByOwner, isStoppedByOwner } from "../host/host.ensure.ts";
import { readOwned } from "../host/host.owned.ts";
import { runAgents } from "../host/manager.continue.ts";
import { DEFAULT_CLAUDE_BIN } from "../host/manager.spawn.ts";
import { outsideSessions, type AgentEntry, type OutsideSession } from "../managers/outside.sessions.ts";
import { contextWindow } from "./context.window.ts";
import { LIVE_LIMIT, LIVE_WINDOW_MIN } from "./dashboard.api.ts";
import { HttpError } from "./filter.params.ts";
import type { Warning } from "../host/health.ts";
import type { HostCall, PingResult } from "../host/host.types.ts";
import type { HealthItem, HealthLink, HostDownBody } from "./managers.types.ts";

// Shared by managers.api.ts and approvals.api.ts: host error mapping, body helpers, and the outside-sessions list.

const HTTP = { badRequest: 400, unavailable: 503, internal: 500 } as const;
const CLI_STATUS: Record<CliError["reason"], number> = { invalid: 400, not_found: 404, conflict: 409, server: 500 };
/** `claude agents --json` is cached this long; the list polls, the CLI is not free. */
export const AGENTS_CACHE_MS = 5000;
const MAX_TEXT = 100_000;
const MINUTE_MS = 60_000;

/** `{ hostStoppedByOwner: true }` while the owner's `host stop` marker exists, else nothing (spread into a body). */
export const stoppedFlag = (): { hostStoppedByOwner?: true } => (isStoppedByOwner() ? { hostStoppedByOwner: true } : {});

/** Host verbs an owner triggers from the page; they clear the "stopped by owner" marker (a background tick may then restart the host). */
const OWNER_VERBS: readonly string[] = ["start", "continue", "send"];

/** `hostCall`, clearing the owner-stop marker first for start/continue/send. */
export function hostCallAs<T>(req: HostCall): Promise<T> {
  if (OWNER_VERBS.includes(req.verb)) clearStoppedByOwner();
  return hostCall<T>(req);
}

/** Host down → 503 with `action: "start-host"` (and `hostStoppedByOwner` after `host stop`); a host error reply keeps its status; bad input → 400; anything else 500. */
export function hostErrorResponse(err: unknown, what: string): Response {
  if (err instanceof HostDownError) return Response.json({ error: err.message, action: "start-host", ...stoppedFlag() } satisfies HostDownBody, { status: HTTP.unavailable });
  if (err instanceof HostCallError) return Response.json({ error: err.message }, { status: err.status });
  if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
  if (err instanceof CliError) return Response.json({ error: err.message }, { status: CLI_STATUS[err.reason] });
  console.error(`dashboard: ${what} failed: ${(err as Error)?.message ?? String(err)}`);
  return Response.json({ error: `${what}: ${(err as Error)?.message ?? String(err)}` }, { status: HTTP.internal });
}

/** Health verbs the host can't run; the UI shows a link or a CLI hint instead (§7.5). Nothing is run from here. */
const HEALTH_LINKS: Record<string, HealthLink> = {
  "policy.enable": { href: "#/policy" },
  "settings.managed": { href: "#/policy" },
  "claude.update": { cli: "claude update" },
};

/** Adds `link` to warnings whose primary action is not a host verb. */
export const withHealthLinks = (warnings: Warning[]): HealthItem[] =>
  warnings.map((w) => (HEALTH_LINKS[w.primaryAction.verb] ? { ...w, link: HEALTH_LINKS[w.primaryAction.verb] } : w));

/** The host's own warnings from `ping` (corrupt state file, leftover processes); empty when it reports none. */
export const hostHealthNow = async (): Promise<Warning[]> => (await hostCall<PingResult>({ verb: "ping", args: {} })).health ?? [];

/** POST /api/managers/host/dismiss `{ code }` → host verb `health.dismiss`. */
export const dismissHostWarning = (body: Record<string, unknown>) => hostCall<{ dismissed: boolean }>({ verb: "health.dismiss", args: { code: str(body, "code") } });

export const isObject =(v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A required string field (non-empty unless `allowEmpty`), capped at MAX_TEXT characters; else a 400 CliError. */
export function str(body: Record<string, unknown>, key: string, allowEmpty = false): string {
  const v = body[key];
  if (typeof v !== "string" || (!allowEmpty && v.trim() === "")) throw new CliError(`${key}: expected a${allowEmpty ? "" : " non-empty"} string`);
  if (v.length > MAX_TEXT) throw new CliError(`${key}: at most ${MAX_TEXT} characters`);
  return v;
}

let agents: { at: number; value: AgentEntry[] | null } | null = null;
let lastAgentsError = "";

/** Clears the `claude agents` cache (tests). */
export const resetAgentsCache = () => {
  agents = null;
};

/** `claude agents --json` (binary from CLAUDE_MANAGER_CLAUDE_BIN, else DEFAULT_CLAUDE_BIN), or null when it is missing, slow or fails. */
async function agentsOrNull(): Promise<AgentEntry[] | null> {
  try {
    const list = await runAgents([process.env.CLAUDE_MANAGER_CLAUDE_BIN || DEFAULT_CLAUDE_BIN]);
    lastAgentsError = "";
    return list;
  } catch (err) {
    // Older claude has no `agents`: the list falls back to quiet-time rules (outside.sessions.ts). Warn once per cause.
    const msg = (err as Error).message;
    if (msg !== lastAgentsError) console.warn(`dashboard: claude agents --json unavailable: ${msg}`);
    lastAgentsError = msg;
    return null;
  }
}

/** Sessions the host doesn't own (live in the db or listed by `claude agents`), for "Other live sessions". */
export async function outsideNow(db: Database, now = Date.now()): Promise<OutsideSession[]> {
  if (!agents || now - agents.at >= AGENTS_CACHE_MS) agents = { at: now, value: await agentsOrNull() };
  const cutoff = new Date(now - LIVE_WINDOW_MIN * MINUTE_MS).toISOString();
  const live = liveSessions(db, cutoff, LIVE_LIMIT).map(({ max_context, ...s }) => {
    const window = contextWindow(s.model, max_context);
    return { ...s, context_window: window, context_left_pct: Math.max(0, Math.round((1 - s.context_used / window) * 100)) };
  });
  return outsideSessions(live, agents.value, Object.keys(readOwned()), now);
}

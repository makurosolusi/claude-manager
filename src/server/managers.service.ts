import type { Database } from "bun:sqlite";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { dayStart } from "../budget/budget.eval.ts";
import { knownSessions, liveSessions } from "../db/dashboard.repository.ts";
import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import { clearStoppedByOwner } from "../host/host.ensure.ts";
import { readForgotten } from "../host/host.forgotten.ts";
import { readOwned } from "../host/host.owned.ts";
import { runAgents } from "../host/manager.continue.ts";
import { divisionManagerAgents } from "../config/config.divisions.ts";
import { loadConfig } from "../config/config.store.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { DEFAULT_CLAUDE_BIN } from "../host/manager.spawn.ts";
import { outsideSessions, type AgentEntry, type OutsideSession } from "../managers/outside.sessions.ts";
import { readBeats, validBeatId, workerHealth } from "../policy/heartbeat.ts";
import { contextWindow } from "./context.window.ts";
import { LIVE_LIMIT, LIVE_WINDOW_MIN } from "./dashboard.api.ts";
import { HttpError } from "./filter.params.ts";
import type { Warning } from "../host/health.ts";
import type { HostCall, PingResult } from "../host/host.types.ts";
import { hostDownResponse, stoppedFlag } from "./host.down.ts";
import type { HealthItem, HealthLink } from "./managers.types.ts";
import { maskTitle, privatePath } from "./privacy.state.ts";

// Shared by managers.api.ts and approvals.api.ts: host error mapping, body helpers, and the outside-sessions list.

const HTTP = { badRequest: 400, internal: 500 } as const;
/**
 * `claude agents --json` is cached this long: the Managers page polls every 5-10 s and each call spawns a claude process.
 * Sessions live in the db still show at once; what only `claude agents` reports can lag by up to this.
 */
export const AGENTS_CACHE_MS = 60_000;
const MAX_TEXT = 100_000;
const MINUTE_MS = 60_000;

export { stoppedFlag };

/** Host verbs an owner triggers from the page; they clear the "stopped by owner" marker (a background tick may then restart the host). */
const OWNER_VERBS: readonly string[] = ["start", "continue", "send"];

/** `hostCall`, clearing the owner-stop marker first for start/continue/send. */
export function hostCallAs<T>(req: HostCall): Promise<T> {
  if (OWNER_VERBS.includes(req.verb)) clearStoppedByOwner();
  return hostCall<T>(req);
}

/** Host down → 503 with `action: "start-host"` (and `hostStoppedByOwner` after `host stop`); a host error reply keeps its status; bad input → 400; anything else 500. */
export function hostErrorResponse(err: unknown, what: string): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return Response.json({ error: err.message }, { status: err.status });
  if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
  if (err instanceof CliError) return Response.json({ error: err.message }, { status: REASON_STATUS[err.reason] });
  console.error(`dashboard: ${what} failed: ${(err as Error)?.message ?? String(err)}`);
  return Response.json({ error: `${what}: ${(err as Error)?.message ?? String(err)}` }, { status: HTTP.internal });
}

/** Health verbs the host can't run; the UI shows a link or a CLI hint instead (§7.5). Nothing is run from here. */
const HEALTH_LINKS: Record<string, HealthLink> = {
  "policy.enable": { href: "#/policy" },
  "settings.managed": { href: "#/policy" },
  "claude.update": { cli: "claude update" },
  "budget.page": { href: "#/managers/budget" },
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

/** The promise, not the list, is cached: concurrent polls while one spawn is in flight share it. */
let agents: { at: number; value: Promise<AgentEntry[] | null> } | null = null;
let lastAgentsError = "";
const spawnAgents = () => runAgents([process.env.CLAUDE_MANAGER_CLAUDE_BIN || DEFAULT_CLAUDE_BIN]);
let agentsRunner = spawnAgents;

/** Clears the `claude agents` cache; tests may swap the runner (default: spawn the claude binary). */
export const resetAgentsCache = (runner: () => Promise<AgentEntry[]> = spawnAgents) => {
  agents = null;
  agentsRunner = runner;
};

/** `claude agents --json` (binary from CLAUDE_MANAGER_CLAUDE_BIN, else DEFAULT_CLAUDE_BIN), or null when it is missing, slow or fails. */
async function agentsOrNull(): Promise<AgentEntry[] | null> {
  try {
    const list = await agentsRunner();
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

/** Beat states of one session's workers, from its heartbeats (none for an invalid id). */
const beatStates = (sessionId: string, now: number) =>
  validBeatId(sessionId) ? [...readBeats(sessionId).values()].map((b) => workerHealth(b, now).state) : [];

/** Workers of this session whose heartbeat went silent; the row tells the owner, the stop happens from that session. */
export const stalledWorkers = (sessionId: string, now: number): number => beatStates(sessionId, now).filter((st) => st === "stalled").length;

/** Workers still running (working, waiting-shell or stalled); `ended` and `done` ones are not counted. */
export const runningWorkers = (sessionId: string, now: number): number => beatStates(sessionId, now).filter((st) => st !== "ended" && st !== "done").length;

/** `{ stalledWorkers, workers }`, or zeros with one logged line: a row whose beats cannot be read must not break the whole list. */
export function workerCounts(sessionId: string, now: number): { stalledWorkers: number; workers: number } {
  try {
    return { stalledWorkers: stalledWorkers(sessionId, now), workers: runningWorkers(sessionId, now) };
  } catch (err) {
    console.warn(`dashboard: workers of session ${sessionId.slice(0, 100)} unreadable: ${err instanceof Error ? err.message : String(err)}`);
    return { stalledWorkers: 0, workers: 0 };
  }
}

/** Main agents set by `install --main-agent` and the `<id>-manager` of every division: sessions running as one are managers too. */
async function installedMainAgents(): Promise<string[]> {
  try {
    const mains = Object.values((await loadManifest()).installs).flatMap((r) => (r.mainAgent ? [r.mainAgent] : []));
    return [...mains, ...divisionManagerAgents(await loadConfig())];
  } catch (err) {
    console.warn(`dashboard: install manifest unreadable, only the "manager" agent marks managers: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/** Sessions the host doesn't own (live in the db or listed by `claude agents`), for "Other live sessions", with their kind and worker counts. */
export async function outsideNow(db: Database, now = Date.now()): Promise<(OutsideSession & { stalledWorkers: number })[]> {
  if (!agents || now - agents.at >= AGENTS_CACHE_MS) agents = { at: now, value: agentsOrNull() };
  const list = await agents.value;
  const cutoff = new Date(now - LIVE_WINDOW_MIN * MINUTE_MS).toISOString();
  const live = liveSessions(db, cutoff, LIVE_LIMIT).map(({ max_context, ...s }) => {
    const window = contextWindow(s.model, max_context);
    return { ...s, context_window: window, context_left_pct: Math.max(0, Math.round((1 - s.context_used / window) * 100)) };
  });
  const ids = [...new Set([...live.map((s) => s.id), ...(list ?? []).flatMap((a) => (typeof a?.sessionId === "string" && a.sessionId ? [a.sessionId] : []))])];
  const known = Object.fromEntries(knownSessions(db, ids, dayStart(new Date(now))).map((k) => [k.id, k]));
  return outsideSessions(live, list, Object.keys(readOwned()), now, await installedMainAgents(), readForgotten(), known)
    .map((o) => ({ ...o, title: maskTitle(o.title), cwd: o.cwd && privatePath(o.cwd), ...(known[o.sessionId] ? { todayUsd: known[o.sessionId]!.today_usd } : {}), ...workerCounts(o.sessionId, now) }));
}

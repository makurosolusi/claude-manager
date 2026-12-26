import { homedir } from "node:os";
import { basename } from "node:path";
import type { Database } from "bun:sqlite";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { dayStart } from "../budget/budget.eval.ts";
import { knownSessions, liveSessions } from "../db/dashboard.repository.ts";
import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import { clearStoppedByOwner } from "../host/host.ensure.ts";
import { readForgotten } from "../host/host.forgotten.ts";
import { readOwned } from "../host/host.owned.ts";
import { divisionAgentName, divisionManagerAgents } from "../config/config.divisions.ts";
import { loadConfig } from "../config/config.store.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { scanLiveClaudes } from "../managers/live.claudes.scan.ts";
import { outsideSessions, type AgentEntry, type OutsideSession } from "../managers/outside.sessions.ts";
import { runningBots } from "../managers/terminal.workers.ts";
import { readBeats, validBeatId, workerHealth } from "../policy/heartbeat.ts";
import { withTitles } from "./chat.title.facts.ts";
import { contextWindow } from "./context.window.ts";
import { LIVE_LIMIT, LIVE_WINDOW_MIN } from "./dashboard.types.ts";
import { HttpError } from "./filter.params.ts";
import type { Warning } from "../host/health.ts";
import type { HostCall, PingResult } from "../host/host.types.ts";
import { knownFolders } from "../claude/claude.projects.ts";
import { listedSpelling } from "./folder.spelling.ts";
import { hostDownResponse, stoppedFlag } from "./host.down.ts";
import type { HealthItem, HealthLink, ManagerRow } from "./managers.types.ts";
import { isPrivacy, maskPaths, maskTitle, privatePath } from "./privacy.state.ts";
import type { ClaudeUpdateResult } from "../host/claude.update.ts";

// Shared by managers.api.ts and approvals.api.ts: host error mapping, body helpers, and the outside-sessions list.

const HTTP = { badRequest: 400, internal: 500 } as const;
/**
 * The live-process scan (`ps` + Claude Code's pid registry, live.claudes.scan.ts) is cached this long: concurrent polls of
 * the Managers page share one scan, and a session that ends drops off within this.
 */
export const AGENTS_CACHE_MS = 5_000;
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

/** The host's `list`, every chat titled (chat.title.facts.ts, prompts only with "Keep prompt text" on) and each better title saved back with the `title` verb. */
export const titledManagers = async (db: Database): Promise<ManagerRow[]> =>
  withTitles(db, (await hostCall<{ managers: ManagerRow[] }>({ verb: "list", args: {} })).managers, (managerId, t) => hostCall({ verb: "title", args: { managerId, ...t, by: "dashboard" } }),
    (await loadConfig()).storePromptText);

/** Host down → 503 with `action: "start-host"` (and `hostStoppedByOwner` after `host stop`); a host error reply keeps its status; bad input → 400; anything else 500. */
export function hostErrorResponse(err: unknown, what: string): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return Response.json({ error: err.message, ...(err.code ? { code: err.code } : {}) }, { status: err.status });
  if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
  if (err instanceof CliError) return Response.json({ error: err.message, ...(err.code ? { code: err.code } : {}) }, { status: REASON_STATUS[err.reason] });
  console.error(`dashboard: ${what} failed: ${(err as Error)?.message ?? String(err)}`);
  return Response.json({ error: `${what}: ${(err as Error)?.message ?? String(err)}` }, { status: HTTP.internal });
}

/** Health verbs the host can't run; the UI shows a link or a CLI hint instead (§7.5). Nothing is run from here. */
const HEALTH_LINKS: Record<string, HealthLink> = {
  "policy.enable": { href: "#/settings/protection" },
  "settings.managed": { href: "#/settings/protection" },
  "claude.update": { cli: "claude update" },
  "budget.page": { href: "#/settings/budget" },
  "connections.page": { href: "#/settings/claude-code" },
  "claude.page": { href: "#/settings/claude-code" },
  "models.page": { href: "#/settings/models" },
};

/** Adds `link` to warnings whose primary action is not a host verb. */
export const withHealthLinks = (warnings: Warning[], local = true): HealthItem[] =>
  warnings.map((w) => privateWarning(w, local)).map((w) => (HEALTH_LINKS[w.primaryAction.verb] ? { ...w, link: HEALTH_LINKS[w.primaryAction.verb] } : w));

/** An absolute path (a run of `/name` parts), its file name captured. */
const ABS_PATH_RE = /(?<![\w.~])\/(?:[^\s/()]+\/)*([^\s/()]+)/g;
/** The same with a folder in it and not inside a link: the other warnings quote what the owner or a program wrote ("/compact", "https://…"). */
const QUOTED_PATH_RE = /(?<![\w.~]|:\/)\/(?:[^\s/()]+\/)+([^\s/()]+)/g;

/** `text` with file names in place of paths; the home folder itself is "~", never its name. */
const fileNames = (text: string, path: RegExp): string => {
  const home = process.env.HOME || homedir();
  const [first = "", ...rest] = home === "/" ? [text] : text.replaceAll(`${home}/`, "/~/").split(home);
  return rest.reduce((t, part) => `${t}${/^[\w-]/.test(part) ? home /* a longer name that starts the same */ : "~"}${part}`, first).replace(path, "$1");
};

/**
 * Warnings name files the way Settings › Claude does (claude.version.api.ts `statusView`): another device sees file names only, this
 * computer sees `~` forms in privacy mode. The facts go through the same mask as the message they stand for.
 */
const privateWarning = (w: Warning, local: boolean): Warning => {
  if (local && !isPrivacy()) return w;
  const mask = local ? maskPaths : (text: string) => fileNames(text, w.claude ? ABS_PATH_RE : QUOTED_PATH_RE);
  const facts = w.facts && Object.fromEntries(Object.entries(w.facts).map(([k, v]) => [k, typeof v === "string" ? mask(v) : v]));
  return { ...w, message: mask(w.message), ...(facts ? { facts } : {}), ...(w.claude ? { claude: { ...w.claude, path: w.claude.path && (local ? privatePath : basename)(w.claude.path) } } : {}) };
};

/** The host's own warnings from `ping` (corrupt state file, leftover processes; empty when none) and when it started. */
export async function hostPingNow(): Promise<{ health: Warning[]; startedAt: string }> {
  const r = await hostCall<PingResult>({ verb: "ping", args: {} });
  return { health: r.health ?? [], startedAt: r.startedAt };
}

/** POST /api/managers/host/claude-update → host verb `claude.update`; in privacy mode no binary path leaves the dashboard. */
export async function updateClaudeCode(): Promise<ClaudeUpdateResult> {
  const r = await hostCall<ClaudeUpdateResult>({ verb: "claude.update", args: {} });
  if (!isPrivacy()) return r;
  const { other, ...rest } = r;
  return { ...rest, binary: null, ...(other ? { other: { binary: other.binary.split("/").pop()!, version: other.version } } : {}) };
}

/** Health action "Restart when idle" / "Restart with <next>" → host verb `connection.restart`: the child picks the connection again once quiet. */
export const restartConnection = (managerId: string) =>
  hostCallAs<{ outcome: "restarted" | "pending" | "none" }>({ verb: "connection.restart", args: { managerId } });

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
const scanLive = (): Promise<AgentEntry[]> => scanLiveClaudes();
let agentsRunner = scanLive;

/** Clears the live-session cache; tests may swap the runner (default: the ps + registry scan). */
export const resetAgentsCache = (runner: () => Promise<AgentEntry[]> = scanLive) => {
  agents = null;
  agentsRunner = runner;
};

/** The live-process scan, through the shared cache (one scan per AGENTS_CACHE_MS). */
function scanCached(now: number): Promise<AgentEntry[] | null> {
  if (!agents || now - agents.at >= AGENTS_CACHE_MS) agents = { at: now, value: agentsOrNull() };
  return agents.value;
}

/**
 * Live state of host records whose session another process holds while the host runs no child for them (the owner
 * resumed it in a terminal), by manager id. `pid` is the host's own child, never counted as "another process".
 */
export async function heldOutside(managers: readonly { id: string; sessionId?: string | null; pid: number | null }[], now = Date.now()): Promise<Map<string, NonNullable<ManagerRow["outside"]>>> {
  const out = new Map<string, NonNullable<ManagerRow["outside"]>>();
  const idle = managers.filter((m) => m.pid === null);
  if (idle.length === 0) return out;
  const bySession = new Map((await scanCached(now) ?? []).flatMap((a) => (a.sessionId && !a.guessed ? [[a.sessionId, a] as const] : [])));
  for (const m of idle) {
    const sid = m.sessionId ?? m.id;
    const a = bySession.get(sid);
    if (!a) continue;
    const status = a.status === "busy" || a.status === "waiting" || a.status === "idle" ? a.status : "unknown";
    out.set(m.id, { status, lastTs: a.lastActivity ?? null, workers: workerCounts(sid, now).workers });
  }
  return out;
}

/** The live sessions, or null when the scan fails (no `ps`): the list then falls back to quiet-time rules. */
async function agentsOrNull(): Promise<AgentEntry[] | null> {
  try {
    const list = await agentsRunner();
    lastAgentsError = "";
    return list;
  } catch (err) {
    // Warn once per cause; outside.sessions.ts treats null as "nothing proves which sessions run".
    const msg = (err as Error).message;
    if (msg !== lastAgentsError) console.warn(`dashboard: live session scan unavailable: ${msg}`);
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

/** Bot types of a session's running workers, or none with one logged line (same rule as `workerCounts`). */
function botsOf(sessionId: string, now: number): string[] {
  try {
    return runningBots(sessionId, now);
  } catch (err) {
    console.warn(`dashboard: worker types of session ${sessionId.slice(0, 100)} unreadable: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/** Main agents set by `install --main-agent` and the `<id>-manager` of every division (sessions running as one are managers too), and division names by agent. */
async function managerAgents(): Promise<{ mains: string[]; divisionOf: Map<string, string> }> {
  try {
    const config = await loadConfig();
    const mains = Object.values((await loadManifest()).installs).flatMap((r) => (r.mainAgent ? [r.mainAgent] : []));
    return { mains: [...mains, ...divisionManagerAgents(config)], divisionOf: new Map((config.divisions?.list ?? []).map((d) => [divisionAgentName(d.id), d.name])) };
  } catch (err) {
    console.warn(`dashboard: install manifest or config unreadable, only the "manager" agent marks managers: ${err instanceof Error ? err.message : String(err)}`);
    return { mains: [], divisionOf: new Map() };
  }
}

/** Sessions the host doesn't own (live in the db or running as a process), for "Other live sessions", with kind, division and worker counts. */
export async function outsideNow(db: Database, now = Date.now()): Promise<(OutsideSession & { stalledWorkers: number; bots: string[] })[]> {
  const list = await scanCached(now);
  const cutoff = new Date(now - LIVE_WINDOW_MIN * MINUTE_MS).toISOString();
  const live = liveSessions(db, cutoff, LIVE_LIMIT).map(({ max_context, ...s }) => {
    const window = contextWindow(s.model, max_context);
    return { ...s, context_window: window, context_left_pct: Math.max(0, Math.round((1 - s.context_used / window) * 100)) };
  });
  const ids = [...new Set([...live.map((s) => s.id), ...(list ?? []).flatMap((a) => (typeof a?.sessionId === "string" && a.sessionId ? [a.sessionId] : []))])];
  const known = Object.fromEntries(knownSessions(db, ids, dayStart(new Date(now))).map((k) => [k.id, k]));
  const { mains, divisionOf } = await managerAgents();
  const spelled = listedSpelling(knownFolders(db), now);
  return Promise.all(outsideSessions(live, list, Object.keys(readOwned()), now, mains, readForgotten(), known)
    .map(async (o) => {
      const division = o.mainAgent ? divisionOf.get(o.mainAgent) : undefined;
      return { ...o, title: maskTitle(o.title), cwd: o.cwd && privatePath(await spelled(o.cwd)), ...(division ? { division } : {}), ...(known[o.sessionId] ? { todayUsd: known[o.sessionId]!.today_usd } : {}), ...workerCounts(o.sessionId, now), bots: botsOf(o.sessionId, now) };
    }));
}

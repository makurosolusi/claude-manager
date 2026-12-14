import { isAbsolute } from "node:path";
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { gitRoot } from "../commands/policy.command.apply.ts";
import { divisionAgentName } from "../config/config.divisions.ts";
import { managersSettings } from "../config/config.managers.ts";
import { divisionForStart } from "../divisions/divisions.service.ts";
import { loadConfig } from "../config/config.store.ts";
import { HostDownError } from "../host/host.client.ts";
import { ensureHost } from "../host/host.ensure.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { callerOfRequest, requestInfo } from "./access.guard.ts";
import { beginRestart, refuseRestart, restartView, waitRestartedHost } from "./host.restart.api.ts";
import { actedBy } from "./devices.store.ts";
import { bad, call, callRecord, fail, HTTP, idPath, isIdWriteRoute, routeIdAction, routeIdRead, trim } from "./managers.id.api.ts";
import { connRestart, isConnRestart } from "./managers.connection.api.ts";
import { heldOutside, dismissHostWarning, updateClaudeCode, hostErrorResponse, hostPingNow, isObject, outsideNow, str, stoppedFlag, workerCounts } from "./managers.service.ts";
import type { DivisionChoices, ManagerRow, ManagersList } from "./managers.types.ts";
import { pathOfId, privateRecord } from "./privacy.state.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

// /api/managers* (PLAN/10 §12): a thin proxy to the host socket. The transcript is read here, no host needed.
// No etag on these writes: host state has one writer (the host) that serializes every verb, and a stale view can't
// clobber anything; conflicts (cap, writer lock, unknown id) come back from the host as 409/404.

const BASE = "/api/managers";
export const MANAGERS_WS_PATH = `${BASE}/ws`;
const HOST_PATH = `${BASE}/host`;
const DISMISS_PATH = `${HOST_PATH}/dismiss`;
const CLAUDE_UPDATE_PATH = `${HOST_PATH}/claude-update`;
const RESTART_PATH = `${HOST_PATH}/restart`;
const [FORBIDDEN, HTTP_ACCEPTED] = [403, 202];
const OUTSIDE_PATH = `${BASE}/outside`;
const CONTINUE_PATH = `${BASE}/continue`;
/** Same shape as the hook's agent_type check; the host validates again before it reaches argv. */
const AGENT_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const DIVISIONS_PATH = `${BASE}/divisions`;
const DIVISION_RE = /^[a-z][a-z0-9-]{0,30}$/;

export const isManagersPath = (p: string) => trim(p) === BASE || trim(p).startsWith(`${BASE}/`);

export function isManagersWriteRoute(method: string, pathname: string): boolean {
  const path = trim(pathname);
  if (path === BASE || path === HOST_PATH || path === DISMISS_PATH || path === CLAUDE_UPDATE_PATH || path === RESTART_PATH || path === CONTINUE_PATH) return method === "POST";
  return isIdWriteRoute(method, path) || isConnRestart(method, path);
}

/** GET /api/managers, /outside, /:id, /:id/transcript (alias /:id/messages). */
export async function routeManagersRead(db: Database, url: URL, req?: Request, _session?: WriteSession, port?: number): Promise<Response> {
  const path = trim(url.pathname);
  try {
    if (path === OUTSIDE_PATH) return Response.json({ items: await outsideNow(db) });
    if (path === RESTART_PATH) return Response.json(restartView(), { headers: { "Cache-Control": "no-store" } });
    if (path === BASE) {
      const [{ managers }, others, config, ping] = await Promise.all([call<{ managers: ManagerRow[] }>({ verb: "list", args: {} }), outsideNow(db), loadConfig(), hostPingNow()]);
      const now = Date.now();
      const held = await heldOutside(managers, now);
      const divisionOf = new Map((config.divisions?.list ?? []).map((d) => [divisionAgentName(d.id), d.name]));
      const rows = managers.map((m) => ({ ...privateRecord(m), ...(existsSync(m.cwd) ? {} : { cwdMissing: true as const }), ...workerCounts(m.id, now), ...(divisionOf.has(m.agent) ? { division: divisionOf.get(m.agent) } : {}), ...(held.has(m.id) ? { outside: held.get(m.id) } : {}) }));
      return Response.json({ managers: rows, others, max: managersSettings(config).settings.hostMaxManagers, hostHealth: ping.health, hostStartedAt: ping.startedAt, ...stoppedFlag() } satisfies ManagersList);
    }
    if (path === DIVISIONS_PATH) return Response.json(await divisionChoices(url.searchParams.get("cwd")));
    const idRes = await routeIdRead(path, url, req, port);
    if (idRes) return idRes;
    return fail(HTTP.notFound, `unknown endpoint ${path}`);
  } catch (err) {
    return hostErrorResponse(err, `GET ${path}`);
  }
}

/** GET /api/managers/divisions[?cwd=]: divisions to start a manager for, and the one set as default for `cwd`. Read-only; the Divisions page has its own API. */
async function divisionChoices(cwd: string | null): Promise<DivisionChoices> {
  const config = await loadConfig();
  return {
    divisions: (config.divisions?.list ?? []).map((d) => ({ id: d.id, name: d.name, roster: d.roster })),
    ...(cwd ? { projectDefault: divisionForStart(config, { cwd: pathOfId(cwd) }) } : {}),
  };
}

/** `workspace` from a POST body (400 unless a boolean): marks a Workspace chat, which the idle reaper pauses sooner. */
function workspaceFlag(body: Record<string, unknown>): { workspace?: true } {
  if (body.workspace !== undefined && typeof body.workspace !== "boolean") throw new CliError("workspace: expected true or false");
  return body.workspace ? { workspace: true } : {};
}

/** POST /api/managers body → `start` args; `cwd` defaults to the dashboard's git root. */
function startArgs(body: Record<string, unknown>) {
  const cwd = body.cwd === undefined ? gitRoot() : pathOfId(str(body, "cwd"));
  if (!isAbsolute(cwd)) throw new CliError("cwd: must be an absolute path");
  const agent = body.agent === undefined ? undefined : str(body, "agent");
  if (agent !== undefined && !AGENT_RE.test(agent)) throw new CliError("agent: use 1-64 letters, digits, _ . : or -");
  const division = body.division === undefined ? undefined : str(body, "division");
  if (division !== undefined && !DIVISION_RE.test(division)) throw new CliError("division: use a division id (lowercase letters, digits, dashes)");
  const prompt = body.prompt === undefined ? undefined : str(body, "prompt", true);
  if (body.separate !== undefined && typeof body.separate !== "boolean") throw new CliError("separate: expected true or false");
  return { cwd, agent, ...(division ? { division } : {}), prompt, separate: body.separate as boolean | undefined, ...workspaceFlag(body) };
}

/** POST /api/managers/continue body → `continue` args; the host resolves a missing cwd from the transcript. */
function continueArgs(body: Record<string, unknown>) {
  const sessionId = str(body, "sessionId");
  if (!isSafeSessionId(sessionId)) throw new CliError("sessionId: must be a UUID");
  if (body.mode !== "resume" && body.mode !== "fork") throw new CliError("mode: use one of resume, fork");
  const cwd = body.cwd === undefined ? undefined : pathOfId(str(body, "cwd"));
  if (cwd !== undefined && !isAbsolute(cwd)) throw new CliError("cwd: must be an absolute path");
  const agent = body.agent === undefined ? undefined : str(body, "agent");
  return { sessionId, mode: body.mode as "resume" | "fork", ...(cwd ? { cwd } : {}), ...(agent ? { agent } : {}), ...workspaceFlag(body) };
}

/** Codes of a connect that never reached a host: the request was not sent, so asking again can't start a chat twice. */
const NOT_SENT = ["ENOENT", "ECONNREFUSED"];

/**
 * Only a failed connect is retried once (on a timeout or a dropped connection the host may have acted). In a host restart
 * it waits for the new host (a message resend is deduped by its uuid); else `start` starts a host not stopped by the owner.
 */
export async function withHost<T>(fn: () => Promise<T>, ensure: typeof ensureHost = ensureHost, start = true): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof HostDownError) || !NOT_SENT.includes((err.cause as NodeJS.ErrnoException | undefined)?.code ?? "")) throw err;
    if (await waitRestartedHost()) return fn();
    if (!start || (await ensure({ allowStart: true, explicit: false })).stoppedByOwner) throw err;
    return fn();
  }
}

/** POST /api/managers, /host, /:id/<action>; DELETE /:id. Host guard and device gate ran before; checkWrite runs here. */
export async function routeManagersWrite(req: Request, _db: Database, pathname: string, session: WriteSession, port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isManagersWriteRoute(req.method, pathname) });
  if (!checked.ok) return checked.res;
  const path = trim(pathname);
  try {
    if (path === HOST_PATH) return Response.json(await ensureHost({ allowStart: true, explicit: true }));
    if (path === RESTART_PATH) return refuseRestart(req, port) ?? Response.json(beginRestart(), { status: HTTP_ACCEPTED });
    if (req.method === "DELETE") return Response.json(await call({ verb: "forget", args: { managerId: idPath(path)!.id } }));
    const body = checked.body ?? {};
    if (!isObject(body)) return bad("body must be a JSON object");
    if (path === DISMISS_PATH) return Response.json(await dismissHostWarning(body));
    // Installing software on this Mac is for the owner at the keyboard, never a paired phone.
    if (path === CLAUDE_UPDATE_PATH) return requestInfo(req).loopback ? Response.json(await updateClaudeCode()) : fail(FORBIDDEN, "update Claude Code from the computer running the dashboard");
    if (path === BASE) return Response.json(await withHost(() => callRecord({ verb: "start", args: { ...startArgs(body), owner: !callerOfRequest(req)?.agent } })), { status: HTTP.created });
    if (path === CONTINUE_PATH) return Response.json(await withHost(() => callRecord({ verb: "continue", args: continueArgs(body) })), { status: HTTP.created });
    const act = () => routeIdAction(path, body, actedBy(req), !callerOfRequest(req)?.agent); // owner: an agent never gets the exhausted override
    return await (isConnRestart(req.method, path) ? connRestart(req, path) : idPath(path)?.sub === "messages" ? withHost(act, ensureHost, false) : act());
  } catch (err) {
    return hostErrorResponse(err, `${req.method} ${path}`);
  }
}

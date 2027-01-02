import { isAbsolute } from "node:path";
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { divisionAgentName } from "../config/config.divisions.ts";
import { managersSettings } from "../config/config.managers.ts";
import { divisionForStart } from "../divisions/divisions.service.ts";
import { loadConfig } from "../config/config.store.ts";
import { HostDownError } from "../host/host.client.ts";
import { ensureHost } from "../host/host.ensure.ts";
import { findTranscript, isSafeSessionId } from "../managers/transcript.read.ts";
import { transcriptCwd } from "../host/manager.continue.ts";
import { callerOfRequest, requestInfo } from "./access.guard.ts";
import { beginRestart, refuseRestart, restartView, waitRestartedHost } from "./host.restart.api.ts";
import { actedBy } from "./devices.store.ts";
import { bad, call, callRecord, fail, HTTP, idPath, isIdWriteRoute, routeIdAction, routeIdRead, tellAtOnce, trim } from "./managers.id.api.ts";
import { connRestart, isConnRestart } from "./managers.connection.api.ts";
import { startArgs, startOrRefuse, workspaceFlag } from "./managers.start.api.ts";
import type { CrossAction } from "../host/central.rules.ts";
import { crossProjectResponse, listVia } from "../host/central.guard.ts";
import { heldOutside, dismissHostWarning, updateClaudeCode, hostErrorResponse, hostPingNow, isObject, outsideNow, str, stoppedFlag, titledManagers, workerCounts } from "./managers.service.ts";
import { knownFolders } from "../claude/claude.projects.ts";
import { listedSpelling } from "./folder.spelling.ts";
import type { DivisionChoices, ManagersList } from "./managers.types.ts";
import { pathOfId, privateRecord } from "./privacy.state.ts";
import { closingChats } from "./workspace.chats.closing.ts";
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
const DIVISIONS_PATH = `${BASE}/divisions`;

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
      const [managers, others, config, ping] = await Promise.all([titledManagers(db), outsideNow(db), loadConfig(), hostPingNow()]);
      const now = Date.now();
      const held = await heldOutside(managers, now);
      const divisionOf = new Map((config.divisions?.list ?? []).map((d) => [divisionAgentName(d.id), d.name]));
      const closing = new Set(closingChats().map((c) => c.id));
      const spelled = listedSpelling(knownFolders(db), now);
      const rows = await Promise.all(managers.map(async (m) => ({ ...privateRecord({ ...m, cwd: await spelled(m.cwd) }), ...(closing.has(m.id) ? { closing: true as const } : {}), ...(existsSync(m.cwd) ? {} : { cwdMissing: true as const }), ...workerCounts(m.id, now), ...(divisionOf.has(m.agent) ? { division: divisionOf.get(m.agent) } : {}), ...(held.has(m.id) ? { outside: held.get(m.id) } : {}) })));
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

/**
 * 403 with the Central hint when an agent starts or acts on a manager outside its own project, or on Central with anything but
 * a message, while a Central exists (T-854); null when allowed. The owner's page (no agent caller) is never refused.
 */
const crossProjectRefused = (req: Request, target: Parameters<typeof crossProjectResponse>[1], action?: CrossAction) =>
  crossProjectResponse(callerOfRequest(req), target, listVia(call), action);

/** The folder Claude Code recorded for `sessionId`, null when there is no transcript or it names none. */
function transcriptFolder(sessionId: string): string | null {
  const path = findTranscript(sessionId);
  return path ? transcriptCwd(path) : null;
}

/** POST /api/managers, /host, /:id/<action>; DELETE /:id. Host guard and device gate ran before; checkWrite runs here. */
export async function routeManagersWrite(req: Request, db: Database, pathname: string, session: WriteSession, port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isManagersWriteRoute(req.method, pathname) });
  if (!checked.ok) return checked.res;
  const path = trim(pathname);
  try {
    if (path === HOST_PATH) return Response.json(await ensureHost({ allowStart: true, explicit: true }));
    if (path === RESTART_PATH) return refuseRestart(req, port) ?? Response.json(beginRestart(), { status: HTTP_ACCEPTED });
    if (isConnRestart(req.method, path)) return await connRestart(req, path); // owner only: an agent is refused before any host read
    const target = idPath(path);
    const refused = target ? await crossProjectRefused(req, { managerId: target.id }, req.method === "POST" && target.sub === "messages" ? "message" : "act") : null;
    if (refused) return refused;
    if (req.method === "DELETE") return Response.json(await call({ verb: "forget", args: { managerId: idPath(path)!.id } }));
    const body = checked.body ?? {};
    if (!isObject(body)) return bad("body must be a JSON object");
    if (path === DISMISS_PATH) return Response.json(await dismissHostWarning(body));
    // Installing software on this Mac is for the owner at the keyboard, never a paired phone.
    if (path === CLAUDE_UPDATE_PATH) return requestInfo(req).loopback ? Response.json(await updateClaudeCode()) : fail(FORBIDDEN, "update Claude Code from the computer running the dashboard");
    if (path === BASE) return (await crossProjectRefused(req, { cwd: startArgs(body).cwd })) ?? await withHost(() => startOrRefuse(db, body, !callerOfRequest(req)?.agent, async (args) => Response.json(await callRecord({ verb: "start", args }), { status: HTTP.created })));
    if (path === CONTINUE_PATH) {
      let args = continueArgs(body);
      // A session the host knows is judged by its record. Else, without a cwd the host takes the transcript's folder, so for an
      // agent that folder is read here, judged, and passed on; none to read is refused while a Central exists.
      const refusedContinue = await crossProjectRefused(req, (list) => {
        if (args.cwd) return { cwd: args.cwd };
        if (list.some((m) => m.id === args.sessionId)) return { managerId: args.sessionId };
        const cwd = transcriptFolder(args.sessionId);
        if (cwd) args = { ...args, cwd };
        return cwd ? { cwd } : null;
      });
      return refusedContinue ?? Response.json(await withHost(() => callRecord({ verb: "continue", args })), { status: HTTP.created });
    }
    const owner = !callerOfRequest(req)?.agent; // an agent never gets the exhausted override
    const act = () => routeIdAction(path, body, actedBy(req), owner);
    if (target?.sub !== "messages") return await act();
    const at = Date.now();
    const sent = await withHost(act, ensureHost, false);
    // An answer on a question card is no new request.
    if (owner && sent.status === HTTP.accepted && body.question !== true) tellAtOnce(target.id, (a) => a.sent({ managerId: target.id, uuid: body.uuid as string, text: body.text as string, at }));
    return sent;
  } catch (err) {
    return hostErrorResponse(err, `${req.method} ${path}`);
  }
}

import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { gitRoot } from "../commands/policy.command.apply.ts";
import { managersSettings } from "../config/config.managers.ts";
import { loadConfig } from "../config/config.store.ts";
import type { Warning } from "../host/health.ts";
import { ensureHost } from "../host/host.ensure.ts";
import type { HostCall, ManagerRecord, RecoverHow } from "../host/host.types.ts";
import { findTranscript, isSafeSessionId, MAX_PAGE_LIMIT, readPage } from "../managers/transcript.read.ts";
import { dismissHostWarning, hostCallAs, hostErrorResponse, hostHealthNow, isObject, outsideNow, str, stoppedFlag, withHealthLinks } from "./managers.service.ts";
import type { ManagerDetail, ManagerRow, ManagersList } from "./managers.types.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

// /api/managers* (PLAN/10 §12): a thin proxy to the host socket. The transcript is read here, no host needed.
// No etag on these writes: host state has one writer (the host) that serializes every verb, and a stale view can't
// clobber anything; conflicts (cap, writer lock, unknown id) come back from the host as 409/404.

const BASE = "/api/managers";
export const MANAGERS_WS_PATH = `${BASE}/ws`;
const HOST_PATH = `${BASE}/host`;
const DISMISS_PATH = `${HOST_PATH}/dismiss`;
const OUTSIDE_PATH = `${BASE}/outside`;
const CONTINUE_PATH = `${BASE}/continue`;
const ID = /^\/api\/managers\/([^/]+)(?:\/([a-z]+))?$/;
const ACTIONS = ["messages", "interrupt", "stop", "pin", "recover"] as const;
const READ_SUBS = ["transcript", "messages"];
/** Same shape as the hook's agent_type check; the host validates again before it reaches argv. */
const AGENT_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const RECOVER_HOW:readonly RecoverHow[] = ["resume", "vault", "new", "brain"];
const HTTP = { ok: 200, created: 201, accepted: 202, badRequest: 400, notFound: 404 } as const;

const trim = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string) => Response.json({ error }, { status });
const bad = (error: string) => fail(HTTP.badRequest, error);
type Action = (typeof ACTIONS)[number];

/** `{ id, sub }` for /api/managers/:id[/sub], or null (reserved names and non-UUIDs are not ids). */
function idPath(pathname: string): { id: string; sub: string | undefined } | null {
  const m = ID.exec(trim(pathname));
  return m && isSafeSessionId(m[1]) ? { id: m[1]!, sub: m[2] } : null;
}

export const isManagersPath = (p: string) => trim(p) === BASE || trim(p).startsWith(`${BASE}/`);

export function isManagersWriteRoute(method: string, pathname: string): boolean {
  const path = trim(pathname);
  if (path === BASE || path === HOST_PATH || path === DISMISS_PATH || path === CONTINUE_PATH) return method === "POST";
  const m = idPath(path);
  if (!m) return false;
  return m.sub === undefined ? method === "DELETE" : method === "POST" && (ACTIONS as readonly string[]).includes(m.sub);
}

const call = <T>(req: HostCall) => hostCallAs<T>(req);
function transcript(id: string, url: URL): Response {
  const path = findTranscript(id);
  if (!path) return fail(HTTP.notFound, `no transcript for session ${id}`);
  const raw = { before: url.searchParams.get("before"), limit: url.searchParams.get("limit") };
  const before = raw.before === null ? undefined : Number(raw.before);
  const limit = raw.limit === null ? undefined : Number(raw.limit);
  if (before !== undefined && !(Number.isInteger(before) && before >= 0)) return bad(`invalid before "${raw.before}": use a byte offset from a previous page`);
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_PAGE_LIMIT)) return bad(`invalid limit "${raw.limit}": use 1-${MAX_PAGE_LIMIT}`);
  // Always show the user's text: this is the owner's own conversation, read from Claude's transcript.
  // `storePromptText` only governs what the analytics DB keeps.
  return Response.json(readPage(path, { before, limit, showUserText: true }));
}

/** The host's `status` view (with its health warnings) plus health links. */
async function detail(id: string): Promise<ManagerDetail> {
  const view = await call<Omit<ManagerDetail, "health"> & { health?: Warning[] }>({ verb: "status", args: { managerId: id } });
  return { ...view, health: withHealthLinks(view.health ?? []) };
}

/** GET /api/managers, /outside, /:id, /:id/transcript (alias /:id/messages). */
export async function routeManagersRead(db: Database, url: URL): Promise<Response> {
  const path = trim(url.pathname);
  try {
    if (path === OUTSIDE_PATH) return Response.json({ items: await outsideNow(db) });
    if (path === BASE) {
      const [{ managers }, others, config, hostHealth] = await Promise.all([call<{ managers: ManagerRow[] }>({ verb: "list", args: {} }), outsideNow(db), loadConfig(), hostHealthNow()]);
      return Response.json({ managers, others, max: managersSettings(config).settings.hostMaxManagers, hostHealth, ...stoppedFlag() } satisfies ManagersList);
    }
    const m = idPath(path);
    if (m && m.sub === undefined) return Response.json(await detail(m.id));
    if (m && READ_SUBS.includes(m.sub!)) return transcript(m.id, url);
    return fail(HTTP.notFound, `unknown endpoint ${path}`);
  } catch (err) {
    return hostErrorResponse(err, `GET ${path}`);
  }
}

/** POST /api/managers body → `start` args; `cwd` defaults to the dashboard's git root. */
function startArgs(body: Record<string, unknown>) {
  const cwd = body.cwd === undefined ? gitRoot() : str(body, "cwd");
  if (!cwd.startsWith("/")) throw new CliError("cwd: must be an absolute path");
  const agent = body.agent === undefined ? undefined : str(body, "agent");
  if (agent !== undefined && !AGENT_RE.test(agent)) throw new CliError("agent: use 1-64 letters, digits, _ . : or -");
  const prompt = body.prompt === undefined ? undefined : str(body, "prompt", true);
  if (body.separate !== undefined && typeof body.separate !== "boolean") throw new CliError("separate: expected true or false");
  return { cwd, agent, prompt, separate: body.separate as boolean | undefined };
}

/** POST /api/managers/continue body → `continue` args; the host resolves a missing cwd from the transcript. */
function continueArgs(body: Record<string, unknown>) {
  const sessionId = str(body, "sessionId");
  if (!isSafeSessionId(sessionId)) throw new CliError("sessionId: must be a UUID");
  if (body.mode !== "resume" && body.mode !== "fork") throw new CliError("mode: use one of resume, fork");
  const cwd = body.cwd === undefined ? undefined : str(body, "cwd");
  if (cwd !== undefined && !cwd.startsWith("/")) throw new CliError("cwd: must be an absolute path");
  return { sessionId, mode: body.mode as "resume" | "fork", ...(cwd ? { cwd } : {}) };
}

async function action(id: string, sub: Action, body: Record<string, unknown>): Promise<Response> {
  const managerId = id;
  if (sub === "messages") {
    const uuid = str(body, "uuid");
    if (!isSafeSessionId(uuid)) throw new CliError("uuid: must be a UUID");
    return Response.json(await call({ verb: "send", args: { managerId, text: str(body, "text"), uuid } }), { status: HTTP.accepted });
  }
  if (sub === "interrupt") return Response.json(await call({ verb: "interrupt", args: { managerId } }), { status: HTTP.accepted });
  if (sub === "stop") return Response.json(await call<ManagerRecord>({ verb: "stop", args: { managerId } }));
  if (sub === "pin") {
    if (typeof body.on !== "boolean") throw new CliError("on: expected true or false");
    return Response.json(await call<ManagerRecord>({ verb: "pin", args: { managerId, pinned: body.on } }));
  }
  const how = body.how as RecoverHow;
  if (!RECOVER_HOW.includes(how)) throw new CliError(`how: use one of ${RECOVER_HOW.join(", ")}`);
  if (body.note !== undefined && typeof body.note !== "boolean") throw new CliError("note: expected true or false");
  return Response.json(await call<ManagerRecord>({ verb: "recover", args: { managerId, how, note: body.note as boolean | undefined } }), { status: HTTP.created });
}

/** POST /api/managers, /host, /:id/<action>; DELETE /:id. Host guard and device gate ran before; checkWrite runs here. */
export async function routeManagersWrite(req: Request, _db: Database, pathname: string, session: WriteSession, port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isManagersWriteRoute(req.method, pathname) });
  if (!checked.ok) return checked.res;
  const path = trim(pathname);
  try {
    if (path === HOST_PATH) return Response.json(await ensureHost({ allowStart: true, explicit: true }));
    if (req.method === "DELETE") return Response.json(await call({ verb: "forget", args: { managerId: idPath(path)!.id } }));
    const body = checked.body ?? {};
    if (!isObject(body)) return bad("body must be a JSON object");
    if (path === DISMISS_PATH) return Response.json(await dismissHostWarning(body));
    if (path === BASE) return Response.json(await call<ManagerRecord>({ verb: "start", args: startArgs(body) }), { status: HTTP.created });
    if (path === CONTINUE_PATH) return Response.json(await call<ManagerRecord>({ verb: "continue", args: continueArgs(body) }), { status: HTTP.created });
    const m = idPath(path)!;
    return await action(m.id, m.sub as Action, body);
  } catch (err) {
    return hostErrorResponse(err, `${req.method} ${path}`);
  }
}

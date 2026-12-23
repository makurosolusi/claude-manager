import { withTurnParts } from "../host/turn.parts.store.ts";
import { readSubagent } from "../managers/subagent.read.ts";
import { linkWorkers, terminalWorkerLog, terminalWorkers } from "../managers/terminal.workers.ts";
import { findTranscript, isSafeSessionId, MAX_PAGE_LIMIT, readPage } from "../managers/transcript.read.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { checkRead } from "./write.guard.ts";

// Read-only view of a Claude Code session the owner runs in his own terminal (PLAN/workspace.terminal-sessions): its
// transcript page and the workers its hooks saw, plus one worker's log. Owner only: an agent gets no transcript, and a GET needs the page token (checkRead). Replies
// and Stop happen in that terminal, so there is no write route.

const VIEW_ROUTE = /^\/api\/managers\/([^/]+)\/terminal$/;
const WORKERS_ROUTE = /^\/api\/managers\/([^/]+)\/terminal\/workers$/;
const LOG_ROUTE = /^\/api\/managers\/([^/]+)\/terminal\/workers\/([^/]+)\/log$/;
const HTTP = { badRequest: 400, forbidden: 403, notFound: 404 } as const;
export const AGENT_REFUSED = "An agent may not read a session's transcript or worker logs; they are the owner's.";

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string) => Response.json({ error }, { status });

/** 403 for a request an agent sent (`claude-manager app`, MCP), else undefined; HTTP requests are the owner's page. */
export const refuseAgent = (req: Request | undefined): Response | undefined => (req && callerOfRequest(req)?.agent ? fail(HTTP.forbidden, AGENT_REFUSED) : undefined);

/** 400 for an invalid id. A host chat's session is allowed: the owner may have resumed it in a terminal. */
const badSession = (id: string): Response | undefined => (isSafeSessionId(id) ? undefined : fail(HTTP.badRequest, "invalid session id"));

function view(id: string, url: URL): Response {
  const path = findTranscript(id);
  if (!path) return fail(HTTP.notFound, `no transcript for session ${id}`);
  const raw = { before: url.searchParams.get("before"), limit: url.searchParams.get("limit") };
  const before = raw.before === null ? undefined : Number(raw.before);
  const limit = raw.limit === null ? undefined : Number(raw.limit);
  if (before !== undefined && !(Number.isInteger(before) && before >= 0)) return fail(HTTP.badRequest, `invalid before "${raw.before}": use a byte offset from a previous page`);
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_PAGE_LIMIT)) return fail(HTTP.badRequest, `invalid limit "${raw.limit}": use 1-${MAX_PAGE_LIMIT}`);
  try {
    return Response.json({ page: withTurnParts(readPage(path, { before, limit, showUserText: true }), id), workers: linkWorkers(terminalWorkers(id), path, id) });
  } catch (err) {
    throw new Error(`terminal session ${id}: ${(err as Error).message}`, { cause: err });
  }
}

/** Only the workers (heartbeats + `subagents/`, linked to their calls): what a host chat with no child of its own reads. */
function workersOnly(id: string): Response {
  try {
    return Response.json({ workers: linkWorkers(terminalWorkers(id), findTranscript(id), id) });
  } catch (err) {
    throw new Error(`workers of session ${id}: ${(err as Error).message}`, { cause: err });
  }
}

function log(id: string, agentId: string): Response {
  const path = terminalWorkerLog(id, agentId);
  try {
    return Response.json({ log: path ? readSubagent(path) : null });
  } catch (err) {
    throw new Error(`worker ${agentId} of terminal session ${id}: ${(err as Error).message}`, { cause: err });
  }
}

export const terminalModule: ApiModule = {
  matches: (p) => VIEW_ROUTE.test(clean(p)) || WORKERS_ROUTE.test(clean(p)) || LOG_ROUTE.test(clean(p)),
  isWrite: () => false,
  read(_db, url, req, session) {
    const p = clean(url.pathname);
    const v = VIEW_ROUTE.exec(p);
    const w = v ? null : WORKERS_ROUTE.exec(p);
    const l = v || w ? null : LOG_ROUTE.exec(p);
    const id = (v ?? w ?? l)?.[1];
    if (id === undefined) return undefined;
    const refused = refuseAgent(req) ?? checkRead(req, session) ?? badSession(id);
    if (refused) return refused;
    if (w) return workersOnly(id);
    return v ? view(id, url) : log(id, l![2]!);
  },
  write: async () => fail(HTTP.notFound, "no write route"),
};

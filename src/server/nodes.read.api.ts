import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openNodesDb, nodesDir } from "../nodes/nodes.db.ts";
import { DIGEST_HEADER, getNode, liveStatus, nodeRows, reportsOf, type ReportQuery } from "../nodes/nodes.service.ts";
import { assertNodeName, runSsh } from "../nodes/nodes.ssh.ts";
import { KINDS } from "../nodes/nodes.types.ts";
import { PRINCIPAL_PATH_WORD, principalThreadOf, threadOf } from "./nodes.thread.api.ts";
import { isPrivacy, privateBoard } from "./privacy.state.ts";
import { isLocal } from "./claude.auth.api.ts";
import { fail, errorResponse, trim } from "./policy.api.ts";
import { checkRead } from "./write.guard.ts";

// The read half of /api/nodes (list, status, reports). Loopback only; the shared seams and route pattern live here so nodes.api.ts (the writes) can import them.

/** Base path of the Nodes API. */
export const NODES_PATH = "/api/nodes";
/** Matches /api/nodes, /api/nodes/<name> and /api/nodes/<name>/(status|reports|attended|ack). */
export const NODES_ROUTE = /^\/api\/nodes(?:\/([^/]+)(?:\/(status|reports|thread|attended|ack))?)?$/;
/** Reports per page when the caller names no limit. */
export const REPORTS_DEFAULT_LIMIT = 5;
/** Most reports one page may hold. */
export const REPORTS_MAX_LIMIT = 100;
/** Largest offset a page may start at (a sanity cap, far above any inbox). */
const MAX_OFFSET = 1_000_000;
export const FORBIDDEN = 403;
export const BAD = 400;
export const NOT_FOUND = 404;
const NOTICE = `${DIGEST_HEADER} Shown as plain text.`;

/** Seams for tests: the ssh runner, and how nodes.db opens (`create` false must never create it). */
export const nodesApiDeps = {
  runSsh,
  openDb: (create: boolean): Database | null => (create || existsSync(join(nodesDir(), "nodes.db")) ? openNodesDb() : null),
};

/** Runs `fn` with nodes.db (null when absent and `create` is false), closing it after; a thrown error becomes the response. */
export async function withDb(create: boolean, what: string, fn: (db: Database | null) => Promise<Response> | Response): Promise<Response> {
  let db: Database | null = null;
  try {
    db = nodesApiDeps.openDb(create);
    return await fn(db);
  } catch (err) {
    return errorResponse(err, what);
  } finally {
    db?.close();
  }
}

/** The path's node name decoded and checked; undefined when the path has none. */
export function decode(raw: string | undefined): string | undefined | Response {
  if (raw === undefined) return undefined;
  try {
    return assertNodeName(decodeURIComponent(raw));
  } catch (err) {
    if (err instanceof URIError) return fail(BAD, "malformed node name in the path");
    return errorResponse(err, "node name");
  }
}

const intParam = (url: URL, key: string, min: number, max: number, fallback: number): number | Response => {
  const raw = url.searchParams.get(key);
  if (raw === null || raw === "") return fallback;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  return n >= min && n <= max ? n : fail(BAD, `${key} must be ${min} to ${max}`);
};

/** The reports query from ?limit (1-100, default 5), ?offset, ?status (unread|all) and ?kind (a known report kind), or the 400 for a bad value. */
function reportQuery(url: URL): ReportQuery | Response {
  const limit = intParam(url, "limit", 1, REPORTS_MAX_LIMIT, REPORTS_DEFAULT_LIMIT);
  if (limit instanceof Response) return limit;
  const offset = intParam(url, "offset", 0, MAX_OFFSET, 0);
  if (offset instanceof Response) return offset;
  const status = url.searchParams.get("status") ?? "unread";
  if (status !== "unread" && status !== "all") return fail(BAD, "status must be unread or all");
  const kind = url.searchParams.get("kind") ?? undefined;
  if (kind !== undefined && !(KINDS as readonly string[]).includes(kind)) return fail(BAD, `kind must be one of ${KINDS.join(", ")}`);
  return { limit, offset, status, kind };
}

function readNode(db: Database | null, name: string, sub: string | undefined, url: URL): Response | Promise<Response> {
  if (!db) return fail(NOT_FOUND, `unknown node ${JSON.stringify(name)}`);
  const row = getNode(db, name);
  if (sub === "status") {
    db.close(); // the ssh call can take 15 s; nothing else is read from the db
    return liveStatus({ ssh: nodesApiDeps.runSsh }, row).then((live) => Response.json(isPrivacy() && live.managers ? { ...live, managers: live.managers.map((m) => (m.board ? { ...m, board: privateBoard(m.board) } : m)) } : live));
  }
  if (sub === "thread") return threadOf(db, name, url);
  if (sub !== "reports") return fail(NOT_FOUND, "not found");
  const q = reportQuery(url);
  if (q instanceof Response) return q;
  return Response.json({ untrusted: true, notice: NOTICE, ...reportsOf(db, name, q) });
}

/** GET /api/nodes, /api/nodes/<name>/status, /reports and /thread of a node; undefined for any other path. */
export function readNodes(url: URL, req?: Request, session?: Parameters<typeof checkRead>[1], port?: number): Response | Promise<Response> | undefined {
  const m = NODES_ROUTE.exec(trim(url.pathname));
  if (!m) return undefined;
  const denied = checkRead(req, session);
  if (denied) return denied;
  if (!isLocal(req, url, port)) return Response.json({ error: "Manage nodes on the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
  if (m[1] === PRINCIPAL_PATH_WORD) {
    if (m[2] !== "thread") return fail(NOT_FOUND, "not found");
    return withDb(false, `GET ${NODES_PATH}/${PRINCIPAL_PATH_WORD}/thread`, (db) => (db ? principalThreadOf(db, url) : Response.json({ principal: null, untrusted: true, notice: "", messages: [], next: null })));
  }
  const name = decode(m[1]);
  if (name instanceof Response) return name;
  if (name === undefined) return withDb(false, `GET ${NODES_PATH}`, (db) => Response.json({ nodes: db ? nodeRows(db, Date.now()) : [] }));
  return withDb(false, `GET ${NODES_PATH}/${m[2] ?? ""}`, (db) => readNode(db, name, m[2], url));
}

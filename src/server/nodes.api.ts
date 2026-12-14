import type { Database } from "bun:sqlite";
import { hostname } from "node:os";
import { hostCall, HostDownError } from "../host/host.client.ts";
import { ackReports, addNode, nodeRows, removeNode, setAttended, type NodesCtx } from "../nodes/nodes.service.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { BAD, decode, FORBIDDEN, NODES_ROUTE, NOT_FOUND, nodesApiDeps, readNodes, withDb } from "./nodes.read.api.ts";
import { fail, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

export { NODES_PATH, nodesApiDeps } from "./nodes.read.api.ts";

// /api/nodes: the owner's Nodes page. Every verb goes through nodes.service.ts, the same code as `claude-manager nodes`.
// Loopback only (a paired phone or a proxied request gets 403), and no agent may write: a node is the owner's decision.

/** Idle seconds the server waits on a Nodes request: an add runs two ssh calls of up to 75 s together. */
export const NODES_IDLE_S = 90;
const MAX_ACK_IDS = 500;
const CREATED = 201;

const isWrite = (method: string, path: string): boolean => {
  const m = NODES_ROUTE.exec(trim(path));
  if (!m) return false;
  const sub = m[2];
  return (method === "POST" && (m[1] === undefined || sub === "attended" || sub === "ack")) || (method === "DELETE" && m[1] !== undefined && sub === undefined);
};

/** Refuses a request that is not the owner's own page on this computer, or that comes from an agent. */
export function refuseNodes(req: Request, port: number): Response | null {
  if (!isLocal(req, new URL(req.url), port)) return Response.json({ error: "Manage nodes on the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
  if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, "An agent may not add, remove or change nodes: ask the owner to use the Nodes page");
  return null;
}

/** Tells the host to rescan the tunnels now; false when it could not (host stopped: nothing to stop or start). The change is already saved, so a failure only warns. */
export async function kick(): Promise<boolean> {
  try {
    await hostCall({ verb: "remotes.kick", args: {} });
    return true;
  } catch (err) {
    if (!(err instanceof HostDownError)) console.warn(`remotes.kick failed after the change was saved; the host picks it up on its next tick: ${(err as Error).message}`);
    return false;
  }
}

const ctxOf = (db: Database): NodesCtx => ({ db, ssh: nodesApiDeps.runSsh, now: Date.now, host: hostname() });
const obj = (b: unknown): Record<string, unknown> => (b !== null && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {});

async function apply(method: string, name: string | undefined, sub: string | undefined, body: Record<string, unknown>): Promise<Response> {
  if (name === undefined) {
    if (typeof body.name !== "string" || typeof body.alias !== "string") return fail(BAD, "name and alias are required");
    const { name: n, alias } = { name: body.name, alias: body.alias };
    return withDb(true, "add node", async (db) => {
      const added = await addNode(ctxOf(db!), n, alias);
      return Response.json({ node: nodeRows(db!, Date.now()).find((r) => r.name === added.name), warning: added.warning }, { status: CREATED });
    });
  }
  if (method === "DELETE") return withDb(false, "remove node", async (db) => {
    if (!db) return fail(NOT_FOUND, `unknown node ${JSON.stringify(name)}`);
    const removed = await removeNode(ctxOf(db), name);
    await kick(); // the host's tunnel for this node stops at once, not on its next tick
    return Response.json(removed);
  });
  if (sub === "attended") {
    if (typeof body.on !== "boolean") return fail(BAD, "on must be true or false");
    const on = body.on;
    return withDb(false, "set attended", async (db) => {
      if (!db) return fail(NOT_FOUND, `unknown node ${JSON.stringify(name)}`);
      await setAttended(ctxOf(db), name, on);
      return Response.json({ name, attended: on });
    });
  }
  const ids = body.ids;
  const target = body.all === true ? { all: true as const } : Array.isArray(ids) && ids.length >= 1 && ids.length <= MAX_ACK_IDS && ids.every((i) => typeof i === "string") ? { ids: ids as string[] } : null;
  if (!target) return fail(BAD, `ack needs all: true or 1 to ${MAX_ACK_IDS} ids`);
  return withDb(false, "ack reports", (db) => (db ? Response.json({ acked: ackReports(db, name, target, Date.now()) }) : fail(NOT_FOUND, `unknown node ${JSON.stringify(name)}`)));
}

/** The /api/nodes routes. */
export const nodesModule: ApiModule = {
  matches: (p) => NODES_ROUTE.test(trim(p)),
  isWrite,
  read: (_db, url, req, session, port) => readNodes(url, req, session, port),
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
    if (!checked.ok) return checked.res;
    const refused = refuseNodes(req, port);
    if (refused) return refused;
    const m = NODES_ROUTE.exec(trim(pathname))!;
    const name = decode(m[1]);
    if (name instanceof Response) return name;
    return apply(req.method, name, m[2], obj(checked.body));
  },
};

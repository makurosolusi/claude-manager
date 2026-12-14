import type { Database } from "bun:sqlite";
import { HostDownError, hostCall } from "../host/host.client.ts";
import { addForward, checkPort, forwardRows, heldPorts, portFree, removeForward, type ForwardRow, type PortFree } from "../nodes/remotes.forwards.ts";
import type { ForwardView } from "../nodes/nodes.view.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { fail, trim } from "./policy.api.ts";
import { kick, refuseNodes } from "./nodes.api.ts";
import { decode, withDb } from "./nodes.read.api.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// /api/remotes/:name/forwards[/:local] and /api/remotes/_ports/:port: custom port forwards of a remote, the same code as `claude-manager remotes forward`.
// Reads need the token and this computer's own page; writes are the owner's alone (checkWrite + refuseNodes), as for the other remotes writes.

const ROUTE = /^\/api\/remotes\/(?:_ports\/([^/]+)|([^/]+)\/forwards(?:\/([^/]+))?)$/;
const FORBIDDEN = 403;
const CREATED = 201;
const BAD = 400;
const NOT_FOUND = 404;
const NOT_ALLOWED = 405;
const PORT_TEXT = /^\d{1,5}$/;

/** Seam for tests: whether a laptop port is free on 127.0.0.1 and ::1. */
export const remotesForwardsDeps: { portFree: PortFree } = { portFree };

const obj = (b: unknown): Record<string, unknown> => (b !== null && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const localOnly = () => Response.json({ error: "Manage remotes on the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });

/** The stored forward as the page sees it, before the host's live state is merged in. */
const stored = (f: ForwardRow): ForwardView => ({
  node: f.node, localPort: f.localPort, remoteHost: f.remoteHost, remotePort: f.remotePort, label: f.label,
  state: "stopped", reason: null, nextRetryAt: null, listening: null, blocked: null, suggested: null,
});

/** The host's live forwards, or null when it is stopped or runs code from before forwards (no `forwards` in its answer). */
async function liveForwards(): Promise<ForwardView[] | null> {
  try {
    const r = await hostCall<{ forwards?: ForwardView[] }>({ verb: "remotes.state", args: {} });
    return r.forwards ?? null;
  } catch (err) {
    if (err instanceof HostDownError) return null;
    throw err;
  }
}

async function list(db: Database, node: string): Promise<Response> {
  const live = await liveForwards();
  const forwards = forwardRows(db, node).map((f) => {
    const l = live?.find((v) => v.node === f.node && v.localPort === f.localPort);
    return l ? { ...l, label: f.label } : stored(f);
  });
  return Response.json({ forwards, hostRunning: live !== null });
}

function read(_db: Database, url: URL, req?: Request, session?: Parameters<typeof checkRead>[1], port?: number): Response | Promise<Response> | undefined {
  const m = ROUTE.exec(trim(url.pathname));
  if (!m) return undefined;
  const denied = checkRead(req, session);
  if (denied) return denied;
  if (!isLocal(req, url, port)) return localOnly();
  if (m[1] !== undefined) {
    if (!PORT_TEXT.test(m[1])) return fail(BAD, "port must be a whole number");
    const n = Number(m[1]);
    return withDb(false, "GET port check", async (db) => Response.json(await checkPort(db ? heldPorts(db) : new Set<number>(), n, remotesForwardsDeps.portFree)));
  }
  const name = decode(m[2]);
  if (name instanceof Response) return name;
  return withDb(false, "GET forwards", (db) => (db ? list(db, name!) : Response.json({ forwards: [], hostRunning: false })));
}

async function apply(req: Request, m: RegExpExecArray, body: Record<string, unknown>): Promise<Response> {
  if (m[1] !== undefined) return fail(NOT_ALLOWED, "method not allowed");
  const name = decode(m[2]);
  if (name instanceof Response) return name;
  if (req.method === "POST" && m[3] === undefined) {
    if (body.remoteHost !== undefined && typeof body.remoteHost !== "string") return fail(BAD, "remoteHost must be text");
    if (body.label !== undefined && body.label !== null && typeof body.label !== "string") return fail(BAD, "label must be text");
    return withDb(false, "add forward", async (db) => {
      if (!db) return fail(NOT_FOUND, `unknown node ${JSON.stringify(name)}`);
      const f = await addForward(db, name!, { localPort: body.localPort as number, remotePort: body.remotePort as number, remoteHost: body.remoteHost as string | undefined, label: body.label as string | undefined }, { portFree: remotesForwardsDeps.portFree });
      return Response.json({ forward: stored(f), hostRunning: await kick() }, { status: CREATED });
    });
  }
  if (req.method === "DELETE" && m[3] !== undefined) {
    if (!PORT_TEXT.test(m[3])) return fail(BAD, "port must be a whole number");
    const local = Number(m[3]);
    return withDb(false, "remove forward", async (db) => {
      if (!db) return fail(NOT_FOUND, `unknown node ${JSON.stringify(name)}`);
      removeForward(db, name!, local);
      return Response.json({ removed: local, hostRunning: await kick() });
    });
  }
  return fail(NOT_ALLOWED, "method not allowed");
}

/** The forwards routes. */
export const remotesForwardsModule: ApiModule = {
  matches: (p) => ROUTE.test(trim(p)),
  isWrite: (method) => method !== "GET",
  read,
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
    if (!checked.ok) return checked.res;
    const refused = refuseNodes(req, port);
    if (refused) return refused;
    return apply(req, ROUTE.exec(trim(pathname))!, obj(checked.body));
  },
};

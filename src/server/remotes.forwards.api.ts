import type { Database } from "bun:sqlite";
import { HostDownError, hostCall } from "../host/host.client.ts";
import { addForward, checkPort, editForward, forwardRows, heldPorts, portFree, removeForward, type ForwardRow, type PortFree } from "../nodes/remotes.forwards.ts";
import type { ForwardPatch, ForwardView } from "../nodes/nodes.view.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { fail, trim } from "./policy.api.ts";
import { kick, refuseNodes } from "./nodes.api.ts";
import { decode, withDb } from "./nodes.read.api.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// /api/remotes/:name/forwards[/:local] and /api/remotes/_ports/:port: custom port forwards of a remote, the same code as `claude-manager remotes forward`.
// Reads need the token and this computer's own page; writes are the owner's alone (checkWrite + refuseNodes), as for the other remotes writes.

// Two plain regexes, not one alternation: the route scan of control.parity.test.ts reads them to find the write routes.
const PORTS_ROUTE = /^\/api\/remotes\/_ports\/([^/]+)$/;
const FORWARDS_ROUTE = /^\/api\/remotes\/([^/]+)\/forwards(?:\/([^/]+))?$/;
/** [port] for the port check, or [undefined, name, local?] for forwards; the port check wins, as `_ports` is no remote's name. */
type Match = readonly [port: string | undefined, name?: string, local?: string];
function route(path: string): Match | null {
  const p = trim(path);
  const port = PORTS_ROUTE.exec(p);
  if (port) return [port[1]];
  const f = FORWARDS_ROUTE.exec(p);
  return f ? [undefined, f[1], f[2]] : null;
}
const FORBIDDEN = 403;
const CREATED = 201;
const BAD = 400;
const NOT_FOUND = 404;
const NOT_ALLOWED = 405;
const PORT_TEXT = /^\d{1,5}$/;
/** The body fields PATCH takes; editForward checks their types. */
const PATCH_KEYS = ["localPort", "remotePort", "remoteHost", "label", "paused"] as const;

/** POST on a remote's forwards adds one, PATCH on one forward edits or pauses it, DELETE removes it; the port check is read-only. Scoped to these paths: isWriteRoute asks every module. */
const isWrite = (method: string, path: string): boolean => {
  const m = route(path);
  if (!m || m[0] !== undefined) return false;
  return method === "POST" ? m[2] === undefined : (method === "DELETE" || method === "PATCH") && m[2] !== undefined;
};

/** Seam for tests: whether a laptop port is free on 127.0.0.1 and ::1. */
export const remotesForwardsDeps: { portFree: PortFree } = { portFree };

const obj = (b: unknown): Record<string, unknown> => (b !== null && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const localOnly = () => Response.json({ error: "Manage remotes on the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });

/** The stored forward as the page sees it, before the host's live state is merged in. */
const stored = (f: ForwardRow): ForwardView => ({
  node: f.node, localPort: f.localPort, remoteHost: f.remoteHost, remotePort: f.remotePort, label: f.label,
  state: "stopped", reason: null, nextRetryAt: null, listening: null, blocked: null, suggested: null, paused: f.paused,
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
    return l ? { ...l, label: f.label, paused: f.paused } : stored(f);
  });
  return Response.json({ forwards, hostRunning: live !== null });
}

function read(_db: Database, url: URL, req?: Request, session?: Parameters<typeof checkRead>[1], port?: number): Response | Promise<Response> | undefined {
  const m = route(url.pathname);
  if (!m) return undefined;
  const denied = checkRead(req, session);
  if (denied) return denied;
  if (!isLocal(req, url, port)) return localOnly();
  if (m[0] !== undefined) {
    if (!PORT_TEXT.test(m[0])) return fail(BAD, "port must be a whole number");
    const n = Number(m[0]);
    return withDb(false, "GET port check", async (db) => Response.json(await checkPort(db ? heldPorts(db) : new Set<number>(), n, remotesForwardsDeps.portFree)));
  }
  const name = decode(m[1]);
  if (name instanceof Response) return name;
  return withDb(false, "GET forwards", (db) => (db ? list(db, name!) : Response.json({ forwards: [], hostRunning: false })));
}

async function apply(req: Request, m: Match, body: Record<string, unknown>): Promise<Response> {
  if (m[0] !== undefined) return fail(NOT_ALLOWED, "method not allowed");
  const name = decode(m[1]);
  if (name instanceof Response) return name;
  if (req.method === "POST" && m[2] === undefined) {
    if (body.remoteHost !== undefined && typeof body.remoteHost !== "string") return fail(BAD, "remoteHost must be text");
    if (body.label !== undefined && body.label !== null && typeof body.label !== "string") return fail(BAD, "label must be text");
    return withDb(false, "add forward", async (db) => {
      if (!db) return fail(NOT_FOUND, `unknown node ${JSON.stringify(name)}`);
      const f = await addForward(db, name!, { localPort: body.localPort as number, remotePort: body.remotePort as number, remoteHost: body.remoteHost as string | undefined, label: body.label as string | undefined }, { portFree: remotesForwardsDeps.portFree });
      return Response.json({ forward: stored(f), hostRunning: await kick() }, { status: CREATED });
    });
  }
  if ((req.method === "DELETE" || req.method === "PATCH") && m[2] !== undefined) {
    if (!PORT_TEXT.test(m[2])) return fail(BAD, "port must be a whole number");
    const local = Number(m[2]);
    if (req.method === "PATCH") {
      const patch: ForwardPatch = {};
      for (const k of PATCH_KEYS) if (body[k] !== undefined) Object.assign(patch, { [k]: body[k] });
      return withDb(false, "edit forward", async (db) => {
        if (!db) return fail(NOT_FOUND, `unknown node ${JSON.stringify(name)}`);
        const f = await editForward(db, name!, local, patch, { portFree: remotesForwardsDeps.portFree });
        return Response.json({ forward: stored(f), hostRunning: await kick() });
      });
    }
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
  matches: (p) => route(p) !== null,
  isWrite,
  read,
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
    if (!checked.ok) return checked.res;
    const refused = refuseNodes(req, port);
    if (refused) return refused;
    return apply(req, route(pathname)!, obj(checked.body));
  },
};

import type { Database } from "bun:sqlite";
import { hostname } from "node:os";
import { hostStream } from "../host/host.client.ts";
import { addRemote, canBind, editRemote, setTunnel, type CanBind, type RemoteEdit, type RemoteRow } from "../nodes/remotes.service.ts";
import { assertNodeName } from "../nodes/nodes.ssh.ts";
import type { NodesCtx } from "../nodes/nodes.service.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { errorResponse, fail, trim } from "./policy.api.ts";
import { kick, nodesApiDeps, refuseNodes } from "./nodes.api.ts";
import { checkRead, checkWrite, type WriteSession } from "./write.guard.ts";

// /api/remotes: the dashboard side of `claude-manager remotes`: add a remote, edit it (PATCH /api/remotes/:name), turn its tunnel on
// or off, and a push stream of tunnel states.
// Same rules as /api/nodes: the owner's own page on this computer only (a tunnelled browser is not that), and no agent may write.

/** Base path of the Remotes API. */
export const REMOTES_PATH = "/api/remotes";
/** The NDJSON stream of tunnel states; the dashboard server must not time it out. */
export const REMOTES_EVENTS_PATH = `${REMOTES_PATH}/events`;
const ROUTE = /^\/api\/remotes(?:\/(events)|\/([^/]+)(?:\/(tunnel))?)?$/;
const FORBIDDEN = 403;
const CREATED = 201;
const BAD = 400;
const NDJSON = { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" };

/** Seam for tests: whether a laptop port can be bound now. */
export const remotesApiDeps: { bindable: CanBind } = { bindable: canBind };

const isWrite = (method: string, path: string): boolean => {
  const m = ROUTE.exec(trim(path));
  if (!m || m[1] !== undefined) return false;
  return method === "POST" ? m[2] === undefined || m[3] !== undefined : method === "PATCH" && m[2] !== undefined && m[3] === undefined;
};

const localOnly = () => Response.json({ error: "Manage remotes on the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
const obj = (b: unknown): Record<string, unknown> => (b !== null && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const view = (r: RemoteRow | null) => (r ? { name: r.name, localPort: r.localPort, remotePort: r.remotePort, tunnelOn: r.tunnelOn } : null);

/** Pushes `{type:"remotes",remotes,forwards,hostRunning}` lines (`forwards` is absent while the host still runs code from before port forwards): the host's states at once and on change; a stopped host is one line with hostRunning false, then the end. */
function events(): Response {
  let close: (() => void) | undefined;
  let ended = false;
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(ctl) {
      const end = () => { if (!ended) { ended = true; ctl.close(); } };
      const send = (remotes: unknown, hostRunning: boolean, forwards?: unknown) => { if (!ended) ctl.enqueue(enc.encode(`${JSON.stringify({ type: "remotes", remotes, forwards, hostRunning })}\n`)); };
      close = hostStream({ verb: "remotes.subscribe", args: {} }, {
        onEvent: (e) => { if (e.type === "remotes") send(e.remotes, true, e.forwards); },
        onError: () => { send([], false); end(); }, // the page reads hostRunning false and reconnects with its backoff
        onClose: end,
      });
    },
    cancel() { ended = true; close?.(); }, // the reader left: the host's close that follows must not close the stream again
  });
  return new Response(body, { headers: NDJSON });
}

function read(_db: Database, url: URL, req?: Request, session?: WriteSession, port?: number): Response | undefined {
  if (trim(url.pathname) !== REMOTES_EVENTS_PATH) return undefined;
  const denied = checkRead(req, session);
  if (denied) return denied;
  return isLocal(req, url, port) ? events() : localOnly();
}

/** Runs `fn` with nodes.db (created when absent), closing it after. */
async function withCtx<T>(fn: (c: NodesCtx) => Promise<T>): Promise<T> {
  const db = nodesApiDeps.openDb(true)!;
  try {
    return await fn({ db, ssh: nodesApiDeps.runSsh, now: Date.now, host: hostname() });
  } finally {
    db.close();
  }
}

/** PATCH body `{ name?, alias?, localPort? }` as an edit, or a 400. */
function editOf(body: Record<string, unknown>): RemoteEdit | Response {
  if (body.name !== undefined && typeof body.name !== "string") return fail(BAD, "name must be text");
  if (body.alias !== undefined && typeof body.alias !== "string") return fail(BAD, "alias must be text");
  if (body.localPort !== undefined && !Number.isInteger(body.localPort)) return fail(BAD, "localPort must be a whole number");
  return { newName: body.name as string | undefined, alias: body.alias as string | undefined, localPort: body.localPort as number | undefined };
}

async function apply(method: string, name: string | undefined, body: Record<string, unknown>): Promise<Response> {
  if (method === "PATCH") {
    const edit = editOf(body);
    if (edit instanceof Response) return edit;
    const done = await withCtx((c) => editRemote(c, assertNodeName(name!), edit, { bindable: remotesApiDeps.bindable }));
    return Response.json({ name: done.name, alias: done.alias, remote: view(done.remote), warning: done.warning, hostRunning: await kick() });
  }
  if (name === undefined) {
    if (typeof body.name !== "string") return fail(BAD, "name is required");
    if (body.alias !== undefined && typeof body.alias !== "string") return fail(BAD, "alias must be text");
    const n = body.name;
    const alias = body.alias as string | undefined;
    const done = await withCtx((c) => addRemote(c, assertNodeName(n), alias, { bindable: remotesApiDeps.bindable }));
    return Response.json({ remote: view(done.remote), warning: done.warning, hostRunning: await kick() }, { status: CREATED });
  }
  if (typeof body.on !== "boolean") return fail(BAD, "on must be true or false");
  const on = body.on;
  const remote = await withCtx((c) => setTunnel(c, assertNodeName(name), on, { bindable: remotesApiDeps.bindable }));
  return Response.json({ remote: view(remote), hostRunning: await kick() });
}

/** The /api/remotes routes. */
export const remotesModule: ApiModule = {
  matches: (p) => ROUTE.test(trim(p)),
  isWrite,
  read,
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
    if (!checked.ok) return checked.res;
    const refused = refuseNodes(req, port);
    if (refused) return refused;
    const name = ROUTE.exec(trim(pathname))![2];
    try {
      return await apply(req.method, name === undefined ? undefined : decodeURIComponent(name), obj(checked.body));
    } catch (err) {
      return err instanceof URIError ? fail(BAD, "malformed node name in the path") : errorResponse(err, `${req.method} ${REMOTES_PATH}`);
    }
  },
};

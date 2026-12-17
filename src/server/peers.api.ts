import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { humanSender, openAndSend, postMessage, refreshDirectories, terminalSender } from "../peers/peers.chat.ts";
import { AUTO_TURN_LIMIT, isThreadId, type LocalManager } from "../peers/peers.chat.types.ts";
import { listContacts } from "../peers/peers.contacts.ts";
import { openPeersDb } from "../peers/peers.db.ts";
import { allEntries, deviceOfHandle, senderLabel, stateManagers } from "../peers/peers.directory.ts";
import { ensureIdentity, renameDevice, setHiddenProjects } from "../peers/peers.identity.ts";
import { createInvite, joinLink } from "../peers/peers.invite.ts";
import { blockDevice, unblockDevice, unlinkDevice } from "../peers/peers.link.ts";
import { ctxDir, registerDevice, RelayError, type PeersCtx } from "../peers/peers.relay.ts";
import { getThread, listThreads, readThread } from "../peers/peers.thread.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { errorResponse, fail, trim } from "./policy.api.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// /api/peers: the owner's Contacts page (linked devices, their projects and managers, threads). Every route is the owner's
// dashboard session alone: this computer only, and an agent holding a page token is refused. Everything another device
// wrote is returned as plain strings (`untrusted: true`); the page must render it as text, never as HTML.
//   GET  /api/peers                  { me, contacts, untrusted }        GET /api/peers/threads         { threads }
//   GET  /api/peers/threads/:id      { thread, messages, untrusted }
//   POST /api/peers/{post,open,name,hide,block,unblock,unlink,invite,join,refresh}

const PEERS_ROOT = "/api/peers";
const ROUTE = /^\/api\/peers(?:\/(threads)(?:\/([^/]+))?|\/(post|open|name|hide|block|unblock|unlink|invite|join|refresh))?$/;
/** A device counts as online when the relay saw it this recently. */
export const ONLINE_MS = 3 * 60_000;
const HTTP = { badRequest: 400, forbidden: 403, notFound: 404, badGateway: 502, conflict: 409 } as const;
const MAX_HIDDEN = 100;

/** Seams for tests: the relay context and the managers of this device. */
export const peersApiDeps: { ctx: () => PeersCtx; managers: () => LocalManager[] } = { ctx: () => ({}), managers: stateManagers };

const isWrite = (method: string, p: string): boolean => method === "POST" && ROUTE.exec(trim(p))?.[3] !== undefined;
const obj = (b: unknown): Record<string, unknown> => (b !== null && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Refuses a request that is not the owner's own page on this computer, or that comes from an agent. */
export function refusePeers(req: Request, port: number): Response | null {
  if (!isLocal(req, new URL(req.url), port)) return Response.json({ error: "Manage contacts on the computer that runs claude-manager", code: "local-only" }, { status: HTTP.forbidden });
  if (callerOfRequest(req)?.agent) return fail(HTTP.forbidden, "An agent may not use the contacts page: ask the owner");
  return null;
}

/** The device's own view: devices with projects and managers, as last known. */
async function overview(ctx: PeersCtx, db: Database): Promise<Response> {
  const me = await ensureIdentity(ctxDir(ctx));
  const entries = allEntries(db, me, peersApiDeps.managers());
  const group = (deviceId: string) => {
    const rows = entries.filter((e) => e.deviceId === deviceId);
    return [...new Set(rows.map((e) => e.project))].map((project) => ({
      project, managers: rows.filter((e) => e.project === project).map((e) => ({ handle: e.handle, address: e.address, label: e.label, name: e.name ?? null, status: e.status, task: e.task ?? null })),
    }));
  };
  const now = Date.now();
  const contacts = listContacts(db).map((c) => ({
    deviceId: c.deviceId, tag: c.deviceId.slice(0, 4), name: c.name, trust: c.trust, blocked: c.blocked, lastSeen: c.lastSeen,
    online: c.lastSeen !== null && now - c.lastSeen < ONLINE_MS && !c.blocked, projects: group(c.deviceId),
  }));
  return Response.json({
    untrusted: true,
    me: { deviceId: me.deviceId, tag: me.deviceId.slice(0, 4), name: me.name, hidden: me.hiddenProjects, projects: group(me.deviceId) },
    contacts,
  });
}

function threadList(db: Database): Response {
  return Response.json({
    untrusted: true,
    threads: listThreads(db).map((t) => ({ id: t.id, title: t.title, members: t.members.length, paused: t.needsOwnerAt !== null || t.autoTurns >= AUTO_TURN_LIMIT })),
  });
}

async function threadView(ctx: PeersCtx, db: Database, id: string): Promise<Response> {
  const t = isThreadId(id) ? getThread(db, id) : null;
  if (!t) return fail(HTTP.notFound, "no such thread");
  const me = (await ensureIdentity(ctxDir(ctx))).deviceId;
  const label = (device: string, handle: string, human: boolean) => senderLabel(db, me, device, handle, human);
  return Response.json({
    untrusted: true,
    thread: { id: t.id, title: t.title, paused: t.needsOwnerAt !== null || t.autoTurns >= AUTO_TURN_LIMIT, members: t.members.map((h) => ({ handle: h, label: label(deviceOfHandle(h), h, false) })) },
    messages: readThread(db, id, me).map((m) => ({ id: m.id, at: m.at, mine: m.mine, text: m.text, read: m.read, label: label(m.device, m.from.handle, m.from.human === true) })),
  });
}

/** Rename tells the relay too; a relay that is down only means it learns the name at the next register. */
async function rename(ctx: PeersCtx, name: string): Promise<Response> {
  const me = await renameDevice(name, ctxDir(ctx));
  try {
    await registerDevice(ctx);
  } catch (err) {
    if (!(err instanceof RelayError)) throw err;
  }
  return Response.json({ name: me.name });
}

/** The body fields each verb needs, and the one that carries its main text (default: the device a block, unblock or unlink names). */
const REQUIRED: Record<string, string[]> = { join: ["link"], name: ["name"], post: ["thread", "text"], open: ["handle", "text"], block: ["device"], unblock: ["device"], unlink: ["device"] };
const MAIN_FIELD: Record<string, string> = { join: "link", name: "name", post: "text", open: "text" };

async function apply(ctx: PeersCtx, db: Database, verb: string, body: Record<string, unknown>): Promise<Response> {
  const missing = (REQUIRED[verb] ?? []).find((k) => !str(body[k]).trim());
  if (missing) return fail(HTTP.badRequest, `${missing} is required`);
  const text = str(body[MAIN_FIELD[verb] ?? "device"]);
  if (verb === "invite") return Response.json(await createInvite(ctx, db, body.mine === true ? "mine" : "contact"));
  if (verb === "join") return Response.json({ contact: await joinLink(ctx, db, text) });
  if (verb === "name") return rename(ctx, text);
  if (verb === "hide") {
    const list = Array.isArray(body.projects) ? body.projects.filter((p): p is string => typeof p === "string").slice(0, MAX_HIDDEN) : null;
    if (!list) return fail(HTTP.badRequest, "projects must be a list of names");
    return Response.json({ hidden: (await setHiddenProjects(list, ctxDir(ctx))).hiddenProjects });
  }
  const me = await ensureIdentity(ctxDir(ctx));
  if (verb === "refresh") return Response.json({ stale: await refreshDirectories(ctx, db, terminalSender(me)) });
  if (verb === "post") {
    const sent = await postMessage(ctx, db, str(body.thread), humanSender(me), text);
    return Response.json({ id: sent.id, notes: sent.notes });
  }
  if (verb === "open") {
    const r = await openAndSend(ctx, db, peersApiDeps.managers(), humanSender(me), [str(body.handle)], text, str(body.title));
    return Response.json({ thread: r.thread.id, notes: r.notes }, { status: 201 });
  }
  const act = verb === "block" ? blockDevice : verb === "unblock" ? unblockDevice : unlinkDevice;
  const r = await act(ctx, db, text);
  return Response.json({ contact: { deviceId: r.contact.deviceId, name: r.contact.name }, relay: r.relay });
}

/** Runs `fn` with the peers db and a context, closing the db; relay and service errors become plain JSON answers. */
async function withPeers(what: string, fn: (ctx: PeersCtx, db: Database) => Promise<Response> | Response): Promise<Response> {
  const ctx = peersApiDeps.ctx();
  let db: Database | null = null;
  try {
    db = openPeersDb(ctx.dir);
    return await fn(ctx, db);
  } catch (err) {
    if (err instanceof RelayError) return fail(err.kind === "unsupported" ? HTTP.conflict : HTTP.badGateway, err.kind === "unsupported" ? "the feedback server is too old for manager chat: update it to 0.6.0 or newer" : err.message);
    return err instanceof CliError ? errorResponse(err, what) : errorResponse(new Error(`${what}: ${(err as Error).message}`), what);
  } finally {
    db?.close();
  }
}

/** The /api/peers routes. */
export const peersModule: ApiModule = {
  matches: (p) => ROUTE.test(trim(p)),
  isWrite,
  read(_db, url, req, session, port) {
    const m = ROUTE.exec(trim(url.pathname));
    if (!m || m[3]) return fail(HTTP.notFound, "not found");
    const denied = checkRead(req, session);
    if (denied) return denied;
    const refused = refusePeers(req!, port ?? 0);
    if (refused) return refused;
    if (!m[1]) return withPeers(`GET ${PEERS_ROOT}`, overview);
    if (!m[2]) return withPeers(`GET ${PEERS_ROOT}/threads`, (_c, db) => threadList(db));
    const id = decodeURIComponent(m[2]);
    return withPeers(`GET ${PEERS_ROOT}/threads/:id`, (ctx, db) => threadView(ctx, db, id));
  },
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
    if (!checked.ok) return checked.res;
    const refused = refusePeers(req, port);
    if (refused) return refused;
    const verb = ROUTE.exec(trim(pathname))?.[3];
    if (!verb) return fail(HTTP.notFound, "not found");
    return withPeers(`POST ${PEERS_ROOT}/${verb}`, (ctx, db) => apply(ctx, db, verb, obj(checked.body)));
  },
};

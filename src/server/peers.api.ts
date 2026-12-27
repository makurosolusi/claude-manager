import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { personName } from "../host/manager.people.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { AUTO_TURN_LIMIT, isThreadId, type LocalManager } from "../peers/peers.chat.types.ts";
import { listContacts } from "../peers/peers.contacts.ts";
import { openPeersDb } from "../peers/peers.db.ts";
import { allEntries, deviceOfHandle, directoryAt, senderLabel, stateManagers } from "../peers/peers.directory.ts";
import { isUnheard } from "../peers/peers.early.ts";
import { ensureIdentity } from "../peers/peers.identity.ts";
import { listOpenInvites } from "../peers/peers.invite.ts";
import { effectivePerms } from "../peers/peers.perms.ts";
import { messageSettings } from "../peers/peers.review.ts";
import { isDirect } from "../peers/peers.settings.ts";
import { serveFile } from "../peers/peers.files.ts";
import { deliveryOf } from "../peers/peers.receipts.ts";
import { ctxDir, RelayError, type PeersCtx } from "../peers/peers.relay.ts";
import { getThread, listThreads, readThread } from "../peers/peers.thread.ts";
import { SEEN_RECENTLY_MS } from "../people/people.send.ts"; // "online", the same here and in the chat: longer than the host's 10 minutes between two looks
import { callerOfRequest } from "./access.guard.ts";
import { deviceOf } from "./devices.store.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { changeMute, mutedNow } from "../peers/peers.review.command.ts";
import { inboxView, isReadVerb, isReviewRoute, isReviewWrite, reviewRead, reviewVerbOf, reviewWrite } from "./peers.api.review.ts";
import { applyPeers, refusePhone, runForPhone } from "./peers.api.write.ts";
import { errorResponse, fail, trim } from "./policy.api.ts";
import { isPrivacy, maskDeep } from "./privacy.state.ts";
import { checkRead, checkWrite, isTunnelRequest } from "./write.guard.ts";

// /api/peers: the owner's Inbox and Inbox › People (linked devices, their projects and managers, threads). Every route is the owner's
// dashboard session alone: this computer, the owner's ssh tunnel or a paired device, and an agent holding a page token is refused.
// A paired device reads everything here and writes with PHONE_VERBS only: chat (post, open, name, refresh), invite a friend and cancel that
// invite, block, unblock, and answer a request (forward = Do it, reject = No, reject-block). Its invite is always a plain friend's: a body that
// asks for more is refused, and so is a block or unblock of the owner's own device (peers.api.write.ts). join, accept, unlink, hide, perms, mute, redirect, message, message-settings and any later verb
// answer 403 "phone_not_allowed". Each invite, cancel, block and answer from it gets an audit row "phone-<verb>" that names the device.
// Everything another device wrote is returned as plain strings (`untrusted: true`); the page must render it as text, never as HTML.
//   GET  /api/peers                  { me, contacts, invites, linking, untrusted }   GET /api/peers/threads   { threads (with unread, kind, people, last, waiting, desk) }
//   GET  /api/peers/threads/:id?limit=   { thread, messages (newest 100 by default, with who, auto, review, desk), more, untrusted }
//   The switch for answers per friend is the contact's `perms.call`; `direct` says whether its messages go to the manager itself (the
//   contact's own `perms.direct`, else the general setting). Both are read in GET /api/peers and set by POST /api/peers/perms.
//   GET  /api/peers/files/<sha256>   a stored attachment's bytes, typed by content (png, jpeg or plain text)
//   POST /api/peers/{post,open,name,hide,block,unblock,unlink,invite,join,refresh,accept,perms,cancel}
//   GET /api/peers/{review,audit,message-settings}, POST /api/peers/{forward,message,redirect,reject,reject-block}, PATCH /api/peers/message-settings: peers.api.review.ts
// Each contact carries `state` ("pending": joined under an older version and never accepted), `heard`, `perms` (effective grants), `via`; `invites` lists the open ones
// (`auto`: made by this device itself to link two own devices); `linking` holds each node auto-link that has not succeeded (autolink:<node>).

const PEERS_ROOT = "/api/peers";
const ROUTE = /^\/api\/peers(?:\/(threads)(?:\/([^/]+))?|\/(post|open|name|hide|block|unblock|unlink|invite|join|refresh|accept|perms|cancel|mute))?$/;
/** GET /api/peers/files/<sha256>: a stored attachment, for the owner's page only (same checks as every read here). */
const FILE_ROUTE = /^\/api\/peers\/files\/([0-9a-f]{64})$/;
/** The owner verbs, one POST route each (kept in step with ROUTE; control.parity.test.ts reads the words from here). */
export const PEERS_VERBS = ["post", "open", "name", "hide", "block", "unblock", "unlink", "invite", "join", "refresh", "accept", "perms", "cancel", "mute"] as const;
/** Longest manager or device name in a thread's pair line. */
const PAIR_NAME_MAX = 40;
const HTTP = { badRequest: 400, forbidden: 403, notFound: 404, badGateway: 502, conflict: 409 } as const;

/** Seams for tests: the relay context and the managers of this device. */
export const peersApiDeps: { ctx: () => PeersCtx; managers: () => LocalManager[] } = { ctx: () => ({}), managers: stateManagers };

const isWrite = (method: string, p: string): boolean => (method === "POST" && ROUTE.exec(trim(p))?.[3] !== undefined) || isReviewWrite(method, p);
const obj = (b: unknown): Record<string, unknown> => (b !== null && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {});

/**
 * All a paired phone may do here: chat, and by the owner's decision of 2026-12-23 invite a friend, block, and answer a request (Do it, No).
 * A verb that is not in this list is refused, so a new one works on the computer only until the owner decides otherwise.
 */
export const PHONE_VERBS: readonly string[] = ["post", "open", "name", "refresh", "invite", "cancel", "block", "unblock", "forward", "reject", "reject-block"];

const isOwnersComputer = (req: Request, port: number): boolean => isLocal(req, new URL(req.url), port) || isTunnelRequest(req);

/**
 * Refuses a request that is not the owner's: this computer, a registered ssh tunnel, or a paired device (its cm_device cookie), and never an agent.
 * `verb` is the write verb, if any: a paired device may use PHONE_VERBS only (403 "phone_not_allowed").
 */
export function refusePeers(req: Request, port: number, verb?: string): Response | null {
  if (callerOfRequest(req)?.agent) return fail(HTTP.forbidden, "An agent may not use the owner's Inbox: ask the owner");
  if (isOwnersComputer(req, port)) return null;
  if (!deviceOf(req)) return Response.json({ error: "Manage contacts on the computer that runs claude-manager", code: "local-only" }, { status: HTTP.forbidden });
  return verb === undefined || PHONE_VERBS.includes(verb) ? null : refusePhone("This works on your computer.");
}

/** A meta value as a JSON object; a damaged row counts as absent (the store rewrites it on the next attempt). */
function metaJson(value: string): Record<string, unknown> | null {
  try {
    return obj(JSON.parse(value));
  } catch {
    return null; // a damaged row is skipped, never shown half-read
  }
}

/** Open invites; `auto` marks the ones peers.mesh.ts made by itself (its `mesh:<device>` meta rows name the invite). */
function openInvites(db: Database): { id: string; trust: string; expiresAt: number; auto: boolean }[] {
  const rows = db.query("SELECT value FROM meta WHERE key LIKE 'mesh:%'").all() as { value: string }[];
  const auto = new Set(rows.map((r) => metaJson(r.value)?.invite).filter((v): v is string => typeof v === "string"));
  return listOpenInvites(db).map((i) => ({ ...i, auto: auto.has(i.id) }));
}

/** The node auto-links that have not succeeded, from their `autolink:<node>` meta rows (nodes.autolink.ts). */
function linkingNodes(db: Database): { node: string; at: number; reason: string | null; retryAt: number | null }[] {
  const rows = db.query("SELECT key, value FROM meta WHERE key LIKE 'autolink:%' ORDER BY key").all() as { key: string; value: string }[];
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  return rows.flatMap((r) => {
    const s = metaJson(r.value);
    if (!s || s.ok === true) return [];
    return [{ node: r.key.slice("autolink:".length), at: num(s.at) ?? 0, reason: typeof s.reason === "string" ? s.reason : null, retryAt: num(s.retryAt) }];
  });
}

/** The device's own view: devices with projects and managers, as last known. */
async function overview(ctx: PeersCtx, db: Database): Promise<Response> {
  const me = await ensureIdentity(ctxDir(ctx));
  const entries = allEntries(db, me, peersApiDeps.managers());
  const group = (deviceId: string) => {
    const rows = entries.filter((e) => e.deviceId === deviceId);
    return [...new Set(rows.map((e) => e.project))].map((project) => ({
      project, managers: rows.filter((e) => e.project === project).map((e) => ({ handle: e.handle, address: e.address, label: e.label, name: e.name ?? null, call: e.call ?? null, animal: e.animal ?? null, callAddress: e.callAddress ?? null, status: e.status, task: e.task ?? null })),
    }));
  };
  const now = Date.now();
  const muted = mutedNow(db, now).contacts;
  const settings = messageSettings(db);
  const contacts = listContacts(db).map((c) => ({
    deviceId: c.deviceId, tag: c.deviceId.slice(0, 4), name: c.name, trust: c.trust, blocked: c.blocked, lastSeen: c.lastSeen, state: c.state, perms: { ...effectivePerms(c), direct: isDirect(settings, c) }, direct: isDirect(settings, c), via: c.via, mutedUntil: muted.get(c.deviceId) ?? null,
    online: c.state === "active" && c.lastSeen !== null && now - c.lastSeen < SEEN_RECENTLY_MS && !c.blocked, projects: group(c.deviceId),
    heard: !isUnheard(db, c.deviceId), // false: this device joined with its code and it has not answered yet (an older version waits for its owner's Accept); messages are kept here
    listed: directoryAt(db, c.deviceId) !== null, // false: it has not given its list of managers yet
  }));
  return Response.json({
    untrusted: true,
    invites: openInvites(db),
    linking: linkingNodes(db),
    me: { deviceId: me.deviceId, tag: me.deviceId.slice(0, 4), name: me.name, hidden: me.hiddenProjects, projects: group(me.deviceId) },
    contacts,
  });
}

/** "Kambing ⇄ Rusa@office": each member's own name (as the sidebar says it), with its device's name when the member is not on this device. */
function pairOf(db: Database, me: string, members: readonly string[], entries: ReturnType<typeof allEntries>): string {
  const contacts = listContacts(db);
  const name = (h: string) => {
    const known = entries.find((e) => e.handle === h);
    const tail = cleanLine(known?.call ? personName(known.call) : known?.name ?? h.slice(h.indexOf("/") + 1), PAIR_NAME_MAX);
    const device = deviceOfHandle(h);
    return device === me ? tail : `${tail}@${cleanLine(contacts.find((c) => c.deviceId === device)?.name ?? device.slice(0, 8), PAIR_NAME_MAX)}`;
  };
  return members.map(name).join(" ⇄ ");
}

async function threadList(ctx: PeersCtx, db: Database): Promise<Response> {
  const identity = await ensureIdentity(ctxDir(ctx));
  const me = identity.deviceId;
  const inbox = inboxView(db, identity, peersApiDeps.managers());
  const unread = db.query("SELECT COUNT(*) AS n FROM messages WHERE thread_id = ? AND read_at IS NULL AND from_device != ?");
  const muted = mutedNow(db).threads;
  const entries = allEntries(db, identity, peersApiDeps.managers());
  const last = db.query("SELECT MAX(at) AS at FROM messages WHERE thread_id = ?");
  return privately({
    untrusted: true,
    threads: listThreads(db).map((t) => ({
      id: t.id, title: t.title, lastAt: (last.get(t.id) as { at: number | null }).at, members: t.members.length, paused: t.needsOwnerAt !== null || t.autoTurns >= AUTO_TURN_LIMIT, unread: (unread.get(t.id, me) as { n: number }).n,
      // "device": the members live on more than one device; "project": all on this one.
      scope: new Set(t.members.map(deviceOfHandle)).size > 1 ? "device" : "project",
      pair: pairOf(db, me, t.members, entries),...(muted.has(t.id) ? { mutedUntil: muted.get(t.id) } : {}), // only a muted thread carries it
      ...inbox.thread(t),
    })),
  });
}

/** The body as JSON; in privacy mode every string in it has its paths masked (thread titles and message text), as the Telegram history does. */
const privately = (body: unknown): Response => Response.json(isPrivacy() ? maskDeep(body) : body);

/** The thread view sends the newest THREAD_PAGE messages; `?limit=` asks for more ("Load older"), up to THREAD_LIMIT_MAX. */
export const THREAD_PAGE = 100;
const THREAD_LIMIT_MAX = 2000;

async function threadView(ctx: PeersCtx, db: Database, id: string, url: URL): Promise<Response> {
  const t = isThreadId(id) ? getThread(db, id) : null;
  if (!t) return fail(HTTP.notFound, "no such thread");
  const raw = Number(url.searchParams.get("limit") ?? THREAD_PAGE);
  const limit = Number.isSafeInteger(raw) && raw > 0 ? Math.min(raw, THREAD_LIMIT_MAX) : THREAD_PAGE;
  const identity = await ensureIdentity(ctxDir(ctx));
  const me = identity.deviceId;
  const label = (device: string, handle: string, human: boolean) => senderLabel(db, me, device, handle, human);
  const extra = inboxView(db, identity, peersApiDeps.managers()).messages(id);
  const all = readThread(db, id, me);
  const messages = all.slice(-limit);
  const ticks = deliveryOf(db, messages.filter((m) => m.mine).map((m) => m.id));
  return privately({
    untrusted: true,
    more: all.length > messages.length,
    thread: { id: t.id, title: t.title, paused: t.needsOwnerAt !== null || t.autoTurns >= AUTO_TURN_LIMIT, members: t.members.map((h) => ({ handle: h, label: label(deviceOfHandle(h), h, false) })) },
    // A file is a reference only; the page fetches its bytes once by hash (GET /api/peers/files/<sha256>).
    messages: messages.map((m) => ({ id: m.id, at: m.at, mine: m.mine, text: m.text, read: m.read, label: label(m.device, m.from.handle, m.from.human === true), delivery: ticks.get(m.id) ?? null, file: m.file ?? null, ...extra(m) })),
  });
}

/** One stored file for the owner's page, typed by its bytes; never rendered by the browser as a page of its own. */
function fileAnswer(ctx: PeersCtx, sha: string): Response {
  const f = serveFile(sha, ctxDir(ctx));
  if (!f) return fail(HTTP.notFound, "no such file here");
  return new Response(f.bytes as Uint8Array<ArrayBuffer>, { headers: { "Content-Type": f.type, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } });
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
  matches: (p) => ROUTE.test(trim(p)) || FILE_ROUTE.test(trim(p)) || isReviewRoute(p),
  isWrite,
  read(_db, url, req, session, port) {
    const file = FILE_ROUTE.exec(trim(url.pathname));
    if (file) {
      const denied = checkRead(req, session);
      if (denied) return denied;
      const refused = refusePeers(req!, port ?? 0);
      if (refused) return refused;
      return withPeers(`GET ${PEERS_ROOT}/files/:sha`, (ctx) => fileAnswer(ctx, file[1]!));
    }
    const m = ROUTE.exec(trim(url.pathname));
    const review = reviewVerbOf(url.pathname);
    if (review && !isReadVerb(review)) return fail(HTTP.notFound, "not found");
    if (!review && m?.[3]) return fail(HTTP.notFound, "not found");
    const denied = checkRead(req, session);
    if (denied) return denied;
    const refused = refusePeers(req!, port ?? 0);
    if (refused) return refused;
    if (review) return withPeers(`GET ${PEERS_ROOT}/${review}`, async (ctx, db) => reviewRead(db, review, url, review === "search" ? (await ensureIdentity(ctxDir(ctx))).deviceId : undefined));
    if (!m) return fail(HTTP.notFound, "not found");
    if (!m[1]) return withPeers(`GET ${PEERS_ROOT}`, overview);
    if (!m[2]) return withPeers(`GET ${PEERS_ROOT}/threads`, threadList);
    const id = decodeURIComponent(m[2]);
    return withPeers(`GET ${PEERS_ROOT}/threads/:id`, (ctx, db) => threadView(ctx, db, id, url));
  },
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
    if (!checked.ok) return checked.res;
    const verb = ROUTE.exec(trim(pathname))?.[3] ?? reviewVerbOf(pathname);
    // Read before the refusal: a phone removed in between is then refused, never taken for the computer.
    const phone = isOwnersComputer(req, port) ? null : deviceOf(req);
    const refused = refusePeers(req, port, verb);
    if (refused) return refused;
    const review = isReviewWrite(req.method, pathname);
    if (!verb || !(review || (PEERS_VERBS as readonly string[]).includes(verb))) return fail(HTTP.notFound, "not found");
    const body = obj(checked.body);
    const run = (ctx: PeersCtx, db: Database): Promise<Response> | Response => {
      if (review) return reviewWrite({ ...ctx, managers: peersApiDeps.managers }, db, verb, body);
      if (verb === "mute") return Response.json(changeMute(db, body)); // { device | thread, for }
      return applyPeers(ctx, db, verb, body, peersApiDeps.managers());
    };
    return withPeers(`${req.method} ${PEERS_ROOT}/${verb}`, (ctx, db) => (phone ? runForPhone(db, phone, verb, checked.body, () => run(ctx, db)) : run(ctx, db)));
  },
};

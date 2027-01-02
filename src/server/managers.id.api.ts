import { CliError } from "../cli.error.ts";
import type { Warning } from "../host/health.ts";
import { cleanManagerName } from "../host/manager.name.ts";
import { HostCallError, HostDownError } from "../host/host.client.ts";
import { MANAGER_NAME_MAX, type HostCall, type ManagerRecord, type RecoverHow } from "../host/host.types.ts";
import type { PermissionMode } from "../policy/policy.types.ts";
import { BYPASS_RISK, SETTABLE_MODES } from "../host/manager.spawn.ts";
import { withTurnLinks } from "../host/turn.links.ts";
import { withTurnParts } from "../host/turn.parts.store.ts";
import { resolvePage } from "../attachments/attachments.resolve.ts";
import { findTranscript, isSafeSessionId, MAX_PAGE_LIMIT, readPage, type TranscriptPage } from "../managers/transcript.read.ts";
import { atOnce, type AtOnce } from "./at.once.wire.ts";
import { isLocal } from "./claude.auth.api.ts";
import { hostCallAs, str, withHealthLinks } from "./managers.service.ts";
import { matter } from "./matter.api.ts";
import { place } from "./matter.place.api.ts";
import type { ManagerDetail } from "./managers.types.ts";
import { stagedImageIds } from "./workspace.upload.ts";
import { privateApproval, privateRecord } from "./privacy.state.ts";

// The /api/managers/:id[/sub] handlers (PLAN/10 §12), split out of managers.api.ts for its line limit.

const ID = /^\/api\/managers\/([^/]+)(?:\/([a-z-]+))?$/;
const ACTIONS = ["messages", "take-back", "interrupt", "stop", "pin", "recover", "rename", "callname", "permission-mode"] as const;
const READ_SUBS = ["transcript", "messages"];
const RECOVER_HOW:readonly RecoverHow[] = ["resume", "vault", "new", "brain", "next"];
export const HTTP = { ok: 200, created: 201, accepted: 202, badRequest: 400, forbidden: 403, notFound: 404 } as const;

export const trim = (p: string) => p.replace(/\/+$/, "") || "/";
export const fail = (status: number, error: string) => Response.json({ error }, { status });
export const bad = (error: string) => fail(HTTP.badRequest, error);
type Action = (typeof ACTIONS)[number];

/** `{ id, sub }` for /api/managers/:id[/sub], or null (reserved names and non-UUIDs are not ids). */
export function idPath(pathname: string): { id: string; sub: string | undefined } | null {
  const m = ID.exec(trim(pathname));
  return m && isSafeSessionId(m[1]) ? { id: m[1]!, sub: m[2] } : null;
}

/** True for DELETE /:id and POST /:id/<action>. */
export function isIdWriteRoute(method: string, path: string): boolean {
  const m = idPath(path);
  if (!m) return false;
  return m.sub === undefined ? method === "DELETE" : method === "POST" && (ACTIONS as readonly string[]).includes(m.sub);
}

export const call = <T>(req: HostCall) => hostCallAs<T>(req);
/** `call` for a verb that answers with a manager record. */
export const callRecord = async (req: HostCall) => privateRecord(await call<ManagerRecord>(req));

/** Session ids seen on a record (every `detail` and `liveSession` call), so a page of transcript reads asks the host at most once per TTL. */
const SESSION_TTL_MS = 5000;
const sessions = new Map<string, { sessionId: string; at: number }>();
/** Test hook: forgets the session ids seen. */
export const resetSessionCache = (): void => sessions.clear();

/** The Claude session behind a manager id: after `/clear` it is the record's `sessionId`. Any other id (a session outside the host, a host that is down) is used as it is. */
async function liveSession(id: string, now = Date.now()): Promise<string> {
  const known = sessions.get(id);
  if (known && now - known.at < SESSION_TTL_MS) return known.sessionId;
  try {
    const sessionId = (await call<{ manager: ManagerRecord }>({ verb: "status", args: { managerId: id } })).manager.sessionId ?? id;
    sessions.set(id, { sessionId, at: now });
    return sessionId;
  } catch (err) {
    if (err instanceof HostDownError || (err instanceof HostCallError && err.status === HTTP.notFound)) return id;
    throw err;
  }
}

async function transcript(id: string, url: URL): Promise<Response> {
  const sessionId = await liveSession(id), path = findTranscript(sessionId);
  if (!path) return fail(HTTP.notFound, `no transcript for session ${id}`);
  const raw = { before: url.searchParams.get("before"), limit: url.searchParams.get("limit") };
  const before = raw.before === null ? undefined : Number(raw.before);
  const limit = raw.limit === null ? undefined : Number(raw.limit);
  if (before !== undefined && !(Number.isInteger(before) && before >= 0)) return bad(`invalid before "${raw.before}": use a byte offset from a previous page`);
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_PAGE_LIMIT)) return bad(`invalid limit "${raw.limit}": use 1-${MAX_PAGE_LIMIT}`);
  // Always show the user's text: this is the owner's own conversation, read from Claude's transcript.
  // `storePromptText` only governs what the analytics DB keeps.
  return Response.json(withTurnLinks(withTurnParts(withStoredImages(readPage(path, { before, limit, showUserText: true }), id, sessionId), sessionId), sessionId));
}

/** The page with the image store applied (and linked to the session it shows); a store that cannot be read leaves the transcript's own images (logged, not fatal). */
function withStoredImages(page: TranscriptPage, id: string, sessionId: string): TranscriptPage {
  try {
    return resolvePage(page, sessionId);
  } catch (err) {
    console.error(`managers: transcript of ${id}: reading the image store failed: ${(err as Error).message}`);
    return page;
  }
}

/** The host's `status` view (with its health warnings) plus health links. */
async function detail(id: string, local: boolean): Promise<ManagerDetail> {
  const view = await call<Omit<ManagerDetail, "health"> & { health?: Warning[] }>({ verb: "status", args: { managerId: id } });
  sessions.set(id, { sessionId: view.manager.sessionId ?? id, at: Date.now() });
  return { ...view, manager: privateRecord(view.manager), approvals: (view.approvals ?? []).map(privateApproval), health: withHealthLinks(view.health ?? [], local) };
}

/** GET /:id, /:id/transcript (alias /:id/messages), /:id/at-once, /:id/matter, /:id/place; undefined when the path is not one of them. */
export async function routeIdRead(path: string, url: URL, req?: Request, port?: number): Promise<Response | undefined> {
  const m = idPath(path);
  if (m && m.sub === undefined) return Response.json(await detail(m.id, isLocal(req, url, port))); // another device: binaries by file name
  if (m && READ_SUBS.includes(m.sub!)) return await transcript(m.id, url);
  if (m && m.sub === "at-once") {
    await call({ verb: "status", args: { managerId: m.id } }); // an unknown chat: the host's 404, as for `GET /:id`
    return Response.json({ items: atOnce.items(m.id) });
  }
  if (m && m.sub === "matter") return await matter(m.id, url);
  if (m && m.sub === "place") return await place(m.id, url);
  return undefined;
}

/** Modes the chat chip may set: every Claude Code mode (the host's SETTABLE_MODES). */
const PERMISSION_MODES = SETTABLE_MODES;

// Host-verb adapter for the workspace verbs (docs/workspace.interfaces.md): `send` with `imageIds`, `permissionMode`.
const hostSend = (managerId: string, text: string, uuid: string, by: string, imageIds: string[], now: boolean, owner: boolean, dictated: boolean, aloud: boolean) =>
  call({ verb: "send", args: { managerId, text, uuid, by, owner, ...(imageIds.length ? { imageIds } : {}), ...(now ? { now } : {}), ...(dictated ? { dictated } : {}), ...(aloud ? { aloud } : {}) } });
const hostPermissionMode = (managerId: string, mode: PermissionMode, by: string, confirm: boolean, task: boolean) => call({ verb: "permissionMode", args: { managerId, mode, by, ...(confirm ? { confirm } : {}), ...(task ? { task } : {}) } });

/** Files an owner message in the task inbox (`tasks.capture`); a failure is logged, never the send's failure (the message is already delivered). */
async function captureRequest(managerId: string, uuid: string, text: string, question: boolean): Promise<void> {
  try {
    await call({ verb: "tasks.capture", args: { managerId, uuid, text, channel: "web", ...(question ? { question } : {}) } });
  } catch (err) {
    console.error(`managers: capturing the owner message ${uuid} for ${managerId} failed: ${(err as Error).message}`);
  }
}

/** Tells "answer at once" after the request was answered: it neither waits for it nor fails with it. */
export function tellAtOnce(managerId: string, tell: (a: AtOnce) => void): void {
  setImmediate(() => {
    try {
      tell(atOnce);
    } catch (err) {
      console.error(`managers: answering at once for ${managerId} failed (${(err as Error).name})`); // name only: the message may quote him
    }
  });
}

async function action(id: string, sub: Action, body: Record<string, unknown>, by: string, owner: boolean): Promise<Response> {
  const managerId = id;
  if (sub === "messages") {
    const uuid = str(body, "uuid");
    if (!isSafeSessionId(uuid)) throw new CliError("uuid: must be a UUID");
    const imageIds = body.attachments === undefined ? [] : stagedImageIds(body.attachments);
    if (body.now !== undefined && typeof body.now !== "boolean") throw new CliError("now: expected true or false");
    if (body.question !== undefined && typeof body.question !== "boolean") throw new CliError("question: expected true or false");
    if (body.dictated !== undefined && typeof body.dictated !== "boolean") throw new CliError("dictated: expected true or false");
    if (body.aloud !== undefined && typeof body.aloud !== "boolean") throw new CliError("aloud: expected true or false");
    const text = str(body, "text");
    const sent = await hostSend(managerId, text, uuid, by, imageIds, body.now === true, owner, owner && body.dictated === true, owner && body.aloud === true);
    if (owner) await captureRequest(managerId, uuid, text, body.question === true); // only the owner's own words: never a manager's or the host's message
    return Response.json(sent, { status: HTTP.accepted });
  }
  if (sub === "take-back") {
    if (!owner) return fail(HTTP.forbidden, "Only the owner takes back a message");
    const uuid = str(body, "uuid");
    if (!isSafeSessionId(uuid)) throw new CliError("uuid: must be a UUID");
    const back = await call<{ takenBack: boolean }>({ verb: "takeBack", args: { managerId, uuid } });
    if (back.takenBack) tellAtOnce(managerId, (a) => a.takenBack(managerId, uuid));
    return Response.json(back);
  }
  if (sub === "callname") {
    const name = body.name;
    if (name !== null && typeof name !== "string") throw new CliError("name: expected a string or null");
    return Response.json(await callRecord({ verb: "callname", args: { managerId, name, by } }));
  }
  if (sub === "permission-mode") {
    if (typeof body.mode !== "string" || !(PERMISSION_MODES as readonly string[]).includes(body.mode)) throw new CliError(`mode: use one of ${PERMISSION_MODES.join(", ")}`);
    if (body.confirm !== undefined && typeof body.confirm !== "boolean") throw new CliError("confirm: expected true or false");
    // bypassPermissions needs `confirm: true` here and at the host verb, as the policy presets ask for it.
    if (body.mode === "bypassPermissions" && body.confirm !== true) throw new CliError(`Not changed. ${BYPASS_RISK} Confirm to use it (confirm: true).`, 1, "conflict");
    if (body.task !== undefined && (body.task !== true || body.mode !== "bypassPermissions")) throw new CliError("task: only true, with bypassPermissions");
    if (body.task && !owner) return fail(HTTP.forbidden, `Only the owner can turn on "Don't ask" for a task`);
    return Response.json(await hostPermissionMode(managerId, body.mode as PermissionMode, by, body.confirm === true, body.task === true));
  }
  if (sub === "interrupt") return Response.json(await call({ verb: "interrupt", args: { managerId } }), { status: HTTP.accepted });
  if (sub === "stop") return Response.json(await callRecord({ verb: "stop", args: { managerId } }));
  if (sub === "pin") {
    if (typeof body.on !== "boolean") throw new CliError("on: expected true or false");
    return Response.json(await callRecord({ verb: "pin", args: { managerId, pinned: body.on } }));
  }
  if (sub === "rename") {
    const name = body.name;
    if (name !== null && typeof name !== "string") throw new CliError("name: expected a string or null");
    if (name !== null && (cleanManagerName(name).length < 1 || cleanManagerName(name).length > MANAGER_NAME_MAX)) throw new CliError(`name: use 1-${MANAGER_NAME_MAX} characters`);
    return Response.json(await callRecord({ verb: "rename", args: { managerId, name, by, ...(owner ? {} : { owner: false }) } }));
  }
  const how = body.how as RecoverHow;
  if (!RECOVER_HOW.includes(how)) throw new CliError(`how: use one of ${RECOVER_HOW.join(", ")}`);
  if (body.note !== undefined && typeof body.note !== "boolean") throw new CliError("note: expected true or false");
  if (how === "next" && !owner) return fail(HTTP.forbidden, "Only the owner moves a chat's requests to a new chat");
  return Response.json(await callRecord({ verb: "recover", args: { managerId, how, note: body.note as boolean | undefined } }), { status: HTTP.created });
}

/** POST /:id/<action> (the path was checked by isManagersWriteRoute). `by` = "loopback" or the paired device id. */
export async function routeIdAction(path: string, body: Record<string, unknown>, by: string, owner = false): Promise<Response> {
  const m = idPath(path)!;
  return await action(m.id, m.sub as Action, body, by, owner);
}

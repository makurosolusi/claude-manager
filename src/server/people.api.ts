import type { Database } from "bun:sqlite";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { freeDiskBytes } from "../nodes/nodes.disk.ts";
import { listContacts } from "../peers/peers.contacts.ts";
import { openPeersDb } from "../peers/peers.db.ts";
import { forgetKeys, openPeopleDb } from "../people/people.db.ts";
import { openFile, refuse, stageFile, type FreeBytes } from "../people/people.files.ts";
import { deleteChat, deleteMessage } from "../people/people.prune.ts";
import { addOutgoing, chatDevices, chatList, chatPage, chatSummary, markRead, noteName, patchChat, saveSettings, sentView, type ChatContact } from "../people/people.store.ts";
import {
  FILE_MAX_BYTES, FILE_NAME_HEADER,
  type ChatAnswer, type ChatPatchAnswer, type DeleteAnswer, type FilePause, type PeopleError, type PeopleErrorCode, type ReadAnswer, type SendAnswer, type SendBody, type SettingsAnswer, type UploadAnswer,
} from "../people/people.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { rfc5987 } from "./browser.downloads.api.ts";
import { refuseWhileAgentWatches } from "./browser.permissions.api.ts";
import { ONLINE_MS, refusePeers } from "./peers.api.ts";
import { chatAsText, dayOf } from "./people.api.export.ts";
import { isPrivacy } from "./privacy.state.ts";
import { isObject } from "./tasks.api.write.ts";
import { checkRead, checkWrite, type WriteSession } from "./write.guard.ts";

// /api/people-chat: the private chat between people (docs/plans/people-chat.md); shapes and codes are in people.types.ts. The owner's
// page and paired devices only: every route, GET included, passes `refusal` before a body is read or a database is opened.
//   GET    /                          chats and contacts        GET    /:device?before=&limit=     one page of a chat
//   GET    /files/:id                 a file, as a download     GET    /:device/export             the whole chat as a text file
//   POST   /files                     raw bytes, x-file-name    POST   /:device/send | /read
//   PATCH  /:device                   nickname, muted, keep     PATCH  /settings                   read receipts
//   DELETE /:device                   the chat, here only       DELETE /:device/messages/:id?mine=1|0&both=1|0
// A file or an export needs the token header like every GET here, so the page fetches it and saves the blob; no link opens it.
// Nothing here sends: the host does (people.host.ts). No log line holds a device, a text, a name or a key.

const BASE = "/api/people-chat";
const FILES = `${BASE}/files`;
const SETTINGS = `${BASE}/settings`;
const FILE = /^\/api\/people-chat\/files\/([^/]+)$/;
const CHAT = /^\/api\/people-chat\/([^/]+)$/;
const EXPORT = /^\/api\/people-chat\/([^/]+)\/export$/;
const ACTION = /^\/api\/people-chat\/([^/]+)\/(send|read)$/;
const MESSAGE = /^\/api\/people-chat\/([^/]+)\/messages\/([^/]+)$/;
const HTTP = { badRequest: 400, forbidden: 403, notFound: 404, conflict: 409, tooLarge: 413, unsupported: 415, internal: 500 } as const;
/** The page's own mark of a new message: sent twice, it is stored once. */
const SEND_KEY = /^[\w-]{8,64}$/;
/** A send body:the longest text as JSON plus a preview picture. */
const SEND_MAX_BYTES = 96 * 1024;
const MB = 1024 ** 2;
const DOWNLOAD_HEADERS = { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'" };
const BROKEN = "The chat could not be opened or saved on this computer. Try again.";

/**
 * `deleteMessage` as the store has it now always tells the other side; with `both` false that notice is taken back before anyone can send it.
 * TODO(T-985, when deleteMessage takes `both` on main): use that one below and remove this.
 */
function deleteHere(db: Database, device: string, id: string, mine: boolean, both: boolean): { both: boolean } {
  return db.transaction(() => {
    const done = deleteMessage(db, device, id, mine);
    if (!both) db.query("DELETE FROM out WHERE device = ? AND kind = 'control' AND body = ?").run(device, JSON.stringify({ t: "delete", id }));
    return { both: both && done.both };
  }).immediate();
}

/**
 * What the store and the host's sender give this file, and the disk; tests replace them.
 * TODO(T-985, when people.send.ts and the `people.kick` verb are on main): kick = hostCall({ verb: "people.kick", args: {} }), pausesOf = the one of people.send.ts.
 */
export const peopleApiDeps: {
  /** Stores a new message; with a `key` it stored before it returns that message's id. */
  add: (db: Database, device: string, body: SendBody & { key?: string }, now: number) => string;
  /** `both`: an own message goes over there too. */
  deleteMessage: (db: Database, device: string, id: string, mine: boolean, both: boolean) => { both: boolean };
  /** Tells the host that something waits to go out; without it the host finds it on its next round. */
  kick: () => unknown;
  /** Why a moving file of this contact stands still. */
  pausesOf: (db: Database, c: ChatContact, now: number) => (fileId: string) => FilePause | null;
  free: FreeBytes;
} = { add: addOutgoing, deleteMessage: deleteHere, kick: () => undefined,pausesOf: () => () => null, free: freeDiskBytes };

const clean = (p: string): string => p.replace(/\/+$/, "") || "/";
const problem = (code: PeopleErrorCode, error: string, status: number): Response => Response.json({ error, code } satisfies PeopleError, { status });
const badRequest = (error: string): CliError => refuse("bad-request", error);
const noChat = (): CliError => refuse("no-chat", "There is no chat with this device.", "not_found");
const notFound = (): Response => problem("bad-request", "not found", HTTP.notFound);

function isWrite(method: string, p: string): boolean {
  if (method === "POST") return p === FILES || ACTION.test(p);
  if (method === "PATCH") return CHAT.test(p);
  return method === "DELETE" && (CHAT.test(p) || MESSAGE.test(p));
}

// ---------------------------------------------------------------- who may use it

/** Why this request may not go on, else null. Reads its headers only. */
async function refusal(req: Request | undefined, session: WriteSession | undefined, port: number): Promise<Response | null> {
  if (req && callerOfRequest(req)?.agent) return problem("agent", "Only the owner can do this: these are private messages between people.", HTTP.forbidden);
  const denied = checkRead(req, session) ?? refusePeers(req!, port);
  if (denied) return denied;
  if (isPrivacy()) return problem("privacy", "Chat is hidden in privacy mode.", HTTP.forbidden);
  const watched = await refuseWhileAgentWatches(req!);
  return watched && problem("agent", ((await watched.json()) as { error: string }).error, watched.status);
}

/** Runs `fn` for the owner alone. `route` is the pattern, never the path: it goes into the log. */
async function guarded(route: string, req: Request | undefined, session: WriteSession | undefined, port: number, fn: () => Response | Promise<Response>): Promise<Response> {
  let res: Response;
  try {
    res = (await refusal(req, session, port)) ?? (await fn());
  } catch (err) {
    if (err instanceof CliError) res = problem((err.code as PeopleErrorCode | undefined) ?? "bad-request", err.message, REASON_STATUS[err.reason]);
    else {
      console.error(`people chat: ${route}: ${(err as Error).message}`);
      res = Response.json({ error: BROKEN }, { status: HTTP.internal });
    }
  }
  res.headers.set("Cache-Control", "no-store");
  return res;
}

function withDb<T>(open: () => Database, fn: (db: Database) => T): T {
  const db = open();
  try {
    return fn(db);
  } finally {
    db.close();
  }
}
const people = <T>(fn: (db: Database) => T): T => withDb(() => openPeopleDb(), fn);

/** Best effort: without the host running the message waits here and goes out when it is. */
async function kick(): Promise<void> {
  try {
    await peopleApiDeps.kick();
  } catch (err) {
    console.error(`people chat: wake the sender: ${(err as Error).message}`);
  }
}

// ---------------------------------------------------------------- the contacts

/** Every linked contact, then each device whose old messages are still here. */
function everyone(db: Database, now: number): ChatContact[] {
  const known = withDb(() => openPeersDb(), listContacts);
  const linked = known.filter((c) => c.state === "active").map((c): ChatContact => ({
    device: c.deviceId, name: c.name, link: c.blocked ? "blocked" : "linked", online: !c.blocked && c.lastSeen !== null && now - c.lastSeen < ONLINE_MS, lastSeen: c.lastSeen,
  }));
  const old = chatDevices(db).filter((d) => !linked.some((c) => c.device === d.device)).map((d): ChatContact => ({
    device: d.device, name: known.find((c) => c.deviceId === d.device)?.name ?? d.name ?? d.device.slice(0, 8), link: "unlinked", online: false, lastSeen: null,
  }));
  return [...linked, ...old];
}

function contactOf(db: Database, device: string): ChatContact {
  const c = everyone(db, Date.now()).find((x) => x.device === device);
  if (!c) throw noChat();
  return c;
}
const shownName = (db: Database, c: ChatContact): string => chatSummary(db, c).nickname ?? c.name;

function mustBeLinked(db: Database, c: ChatContact): void {
  if (c.link === "unlinked") throw refuse("unlinked", `You are no longer connected to ${shownName(db, c)}. Old messages stay here.`, "conflict");
}

// ---------------------------------------------------------------- reading

/** A whole number of the query; undefined when it is not given. */
function numberOf(q: URLSearchParams, key: string): number | undefined {
  const v = q.get(key);
  if (v === null) return undefined;
  if (!/^\d{1,15}$/.test(v)) throw badRequest(`${key}: expected a whole number`);
  return Number(v);
}

function chat(device: string, q: URLSearchParams): ChatAnswer {
  const page = { before: numberOf(q, "before"), limit: numberOf(q, "limit") };
  return people((db) => {
    const c = contactOf(db, device);
    return { chat: chatSummary(db, c), ...chatPage(db, device, page, peopleApiDeps.pausesOf(db, c, Date.now())) };
  });
}

const attachment = (name: string): string => `attachment; filename*=UTF-8''${rfc5987(name.toWellFormed())}`; // half an emoji cannot be encoded

/** Always a download. Its type is one of the four pictures `sniffImage` knows by content, else plain bytes. */
function file(id: string): Response {
  const f = people((db) => openFile(db, id));
  return new Response(f.bytes, { headers: { ...DOWNLOAD_HEADERS, "Content-Type": f.picture ?? "application/octet-stream", "Content-Disposition": attachment(f.name) } });
}

function exported(device: string): Response {
  const now = Date.now();
  const { name, text } = people((db) => {
    const c = contactOf(db, device);
    const name = shownName(db, c);
    return { name, text: chatAsText(db, device, name, now) };
  });
  return new Response(text, { headers: { ...DOWNLOAD_HEADERS, "Content-Type": "text/plain;charset=utf-8", "Content-Disposition": attachment(`Chat with ${name} ${dayOf(now)}.txt`) } });
}

// ---------------------------------------------------------------- writing

/** A body `checkWrite` refused, as a sentence with its code; the other refusals stay as every route words them. */
async function bodyRefusal(req: Request, res: Response, isUpload: boolean): Promise<Response> {
  if (res.status === HTTP.tooLarge) {
    if (!isUpload) return problem("too-long", "This message is too long.", res.status);
    const size = Number(req.headers.get("content-length") ?? 0);
    return problem("too-big", `This file is ${size > FILE_MAX_BYTES ? `${Math.ceil(size / MB)} MB` : "too big"}. The limit is ${FILE_MAX_BYTES / MB} MB.`, res.status);
  }
  if (res.status !== HTTP.badRequest && res.status !== HTTP.unsupported) return res;
  return problem("bad-request", ((await res.json()) as { error: string }).error, res.status);
}

function fileNameOf(req: Request): string {
  try {
    return decodeURIComponent(req.headers.get(FILE_NAME_HEADER) ?? "");
  } catch {
    throw badRequest(`${FILE_NAME_HEADER}: expected a URI-encoded name`);
  }
}

function send(device: string, body: Record<string, unknown>): SendAnswer {
  if (body.key !== undefined && !(typeof body.key === "string" && SEND_KEY.test(body.key))) throw badRequest("key: expected 8 to 64 letters, digits, _ or -");
  return people((db) => {
    const c = contactOf(db, device);
    mustBeLinked(db, c);
    const who = shownName(db, c);
    if (c.link === "blocked") throw refuse("blocked", `You blocked ${who}. Unblock them to write again.`, "conflict");
    const { ready, caps } = chatSummary(db, c); // before their hello nobody knows: the message waits
    const need = body.file === undefined ? "text" : "file";
    if (ready === "ready" && !caps.includes(need)) throw refuse("no-cap", `${who}'s claude-manager is too old for ${need === "file" ? "files" : "chat"}. Ask them to update it.`, "conflict");
    const id = peopleApiDeps.add(db, device, body as unknown as SendBody, Date.now()); // checks the other fields itself
    noteName(db, device, c.name);
    return { message: sentView(db, device, id) };
  });
}

/** Deletes with `fn`. A device that is not linked gets nothing: what would tell it about the deletion is dropped with its keys. */
function remove(device: string, fn: (db: Database) => boolean): DeleteAnswer {
  return people((db) => {
    const { link } = contactOf(db, device);
    const both = fn(db);
    if (link === "unlinked") forgetKeys(db, device);
    return { ok: true, both: both && link === "linked" };
  });
}

/** A whole chat (here only), or one message: `mine` says whose; `both` also takes it away over there, not given means only here. */
function removal(path: string, q: URLSearchParams): DeleteAnswer {
  const m = MESSAGE.exec(path);
  if (!m) {
    const device = CHAT.exec(path)![1]!;
    return remove(device, (db) => (deleteChat(db, device), false));
  }
  const [mine, both] = [q.get("mine"), q.get("both") ?? "0"];
  if ((mine !== "1" && mine !== "0") || (both !== "1" && both !== "0")) throw badRequest("mine and both: expected 1 or 0");
  return remove(m[1]!, (db) => peopleApiDeps.deleteMessage(db, m[1]!, m[2]!, mine === "1", both === "1").both);
}

async function change(req: Request, path: string, given: unknown): Promise<Response> {
  if (req.method === "DELETE") {
    const answer = removal(path, new URL(req.url).searchParams);
    await kick();
    return Response.json(answer);
  }
  if (!isObject(given)) throw badRequest("Expected a JSON object.");
  if (path === SETTINGS) return Response.json({ settings: people((db) => saveSettings(db, given)) } satisfies SettingsAnswer);
  if (req.method === "PATCH") {
    const device = CHAT.exec(path)![1]!;
    return Response.json(people((db): ChatPatchAnswer => {
      const c = contactOf(db, device);
      mustBeLinked(db, c);
      patchChat(db, device, given);
      return { chat: chatSummary(db, c) };
    }));
  }
  const [, device, action] = ACTION.exec(path) as unknown as [string, string, string];
  let answer: SendAnswer | ReadAnswer;
  if (action === "send") answer = send(device, given);
  else {
    const { upTo } = given;
    if (!Number.isSafeInteger(upTo) || (upTo as number) < 0) throw badRequest("upTo: expected a whole number");
    answer = people((db) => ({ unread: markRead(db, contactOf(db, device).device, upTo as number, Date.now()) }));
  }
  await kick();
  return Response.json(answer);
}

/** The route's pattern for the log. */
const patternOf = (method: string, p: string): string =>
  `${method} ${FILE.test(p) ? "/files/:id" : MESSAGE.test(p) ? "/:device/messages/:id" : p === BASE || p === FILES || p === SETTINGS ? p.slice(BASE.length) || "/" : p.replace(/^\/api\/people-chat\/[^/]+/, "/:device")}`;

export const peopleModule: ApiModule = {
  matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
  isWrite: (method, p) => isWrite(method, clean(p)),
  read(_db, url, req, session, port) {
    const path = clean(url.pathname);
    return guarded(patternOf("GET", path), req, session, port ?? 0, () => {
      if (path === BASE) return Response.json(people((db) => chatList(db, everyone(db, Date.now()))));
      const [one, asText, stored] = [CHAT.exec(path), EXPORT.exec(path), FILE.exec(path)];
      if (stored) return file(stored[1]!);
      if (asText) return exported(asText[1]!);
      return one ? Response.json(chat(one[1]!, url.searchParams)) : notFound();
    });
  },
  write(req, _db, pathname, session, port) {
    const path = clean(pathname);
    return guarded(patternOf(req.method, path), req, session, port, async () => {
      const isUpload = path === FILES && req.method === "POST";
      const name = isUpload ? fileNameOf(req) : "";
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, path), ...(isUpload ? { raw: true, maxBytes: FILE_MAX_BYTES } : { maxBytes: SEND_MAX_BYTES }) });
      if (!checked.ok) return bodyRefusal(req, checked.res, isUpload);
      if (!isUpload) return change(req, path, checked.body);
      return Response.json({ file: people((db) => stageFile(db, name, checked.body as Uint8Array, Date.now(), undefined, peopleApiDeps.free)) } satisfies UploadAnswer);
    });
  },
};

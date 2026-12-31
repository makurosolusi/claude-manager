import { ownChats } from "../chats/chats.link.ts";
import { ChatsFail, logKind } from "../chats/chats.mtcute.ts";
import type { Picture } from "../chats/chats.send.ts";
import { CHAT_PAGE, type ChatsError } from "../chats/chats.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { refuseWhileAgentWatches } from "./browser.permissions.api.ts";
import { refusePeers } from "./peers.api.ts";
import { isPrivacy } from "./privacy.state.ts";
import { isObject } from "./tasks.api.write.ts";
import { checkRead, checkWrite, type WriteSession } from "./write.guard.ts";

// /api/chats: his own Telegram conversations in the Messages card; shapes and codes are in chats/chats.types.ts. The owner's page
// only: every route, GET included, passes `refusal` before a body is read or anything is connected.
//   GET    /                          the state and the list; also the sign that somebody looks
//   GET    /:chat?before=&limit=      one page of a conversation
//   GET    /:chat/avatar              GET    /:chat/photo/:message        a picture's bytes
//   POST   /link | /password          DELETE /link?app=1                  signing in and out
//   POST   /:chat/send | /:chat/read
// No log line holds a path, a name, a text or an id.

const BASE = "/api/chats";
const LINK = `${BASE}/link`;
const PASSWORD = `${BASE}/password`;
const CHAT = /^\/api\/chats\/(-?\d{1,16})$/;
const AVATAR = /^\/api\/chats\/(-?\d{1,16})\/avatar$/;
const PHOTO = /^\/api\/chats\/(-?\d{1,16})\/photo\/(\d{1,15})$/;
const ACTION = /^\/api\/chats\/(-?\d{1,16})\/(send|read)$/;
/** The longest text as JSON, with room to spare: more is refused before it is read. */
const BODY_MAX_BYTES = 96 * 1024;
const STATUS: Record<ChatsError["code"], number> = {
  agent: 403, privacy: 403, "no-write": 403, unlinked: 409, "no-chat": 404, "no-message": 404, wait: 429, offline: 503, "too-long": 413, empty: 400, "bad-request": 400, unsure: 504, failed: 502,
};

const clean = (p: string): string => p.replace(/\/+$/, "") || "/";
const problem = (code: ChatsError["code"], error: string, status = STATUS[code], until?: number): Response => Response.json({ error, code, until } satisfies ChatsError, { status });
const badRequest = (error: string) => new ChatsFail("bad-request", error);
const notFound = (): Response => problem("bad-request", "not found", 404);

function isWrite(method: string, p: string): boolean {
  return method === "POST" ? p === LINK || p === PASSWORD || ACTION.test(p) : method === "DELETE" && p === LINK;
}

/** Why this request may not go on, else null. Reads its headers only. */
async function refusal(req: Request | undefined, session: WriteSession | undefined, port: number): Promise<Response | null> {
  if (req && callerOfRequest(req)?.agent) return problem("agent", "Only the owner can do this: these are his private messages.");
  if (isPrivacy()) return problem("privacy", "Chats are hidden in privacy mode.");
  const denied = checkRead(req, session) ?? refusePeers(req!, port);
  if (denied) return denied;
  const watched = await refuseWhileAgentWatches(req!);
  if (!watched) return null;
  // With nothing linked there is no chat to hide: the card goes on inviting him.
  const state = req!.method === "GET" && clean(new URL(req!.url).pathname) === BASE ? await ownChats.link.look() : null;
  if (state?.step === "unlinked") return Response.json(state);
  return problem("agent", ((await watched.json()) as { error: string }).error, watched.status);
}

/** Runs `fn` for the owner alone. */
async function guarded(req: Request | undefined, session: WriteSession | undefined, port: number, fn: () => Promise<Response>): Promise<Response> {
  let res: Response;
  try {
    res = (await refusal(req, session, port)) ?? (await fn());
  } catch (err) {
    if (err instanceof ChatsFail) res = problem(err.code, err.message, STATUS[err.code], err.until);
    else {
      logKind("a request of the page", err);
      res = problem("failed", "That did not work on this computer. Try again.", 500);
    }
  }
  res.headers.set("Cache-Control", "no-store");
  return res;
}

function numberOf(q: URLSearchParams, key: string): number | undefined {
  const v = q.get(key);
  if (v === null) return undefined;
  if (!/^[1-9]\d{0,14}$/.test(v)) throw badRequest(`${key}: expected a whole number above 0`);
  return Number(v);
}

const picture = ({ bytes, type }: Picture): Response =>
  new Response(bytes as BodyInit, { headers: { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'" } });

async function read(path: string, q: URLSearchParams): Promise<Response> {
  const { link } = ownChats;
  if (path === BASE) return Response.json(await link.look());
  const [chat, avatar, photo] = [CHAT, AVATAR, PHOTO].map((re) => re.exec(path));
  if (chat) return Response.json(await link.page(chat[1]!, { before: numberOf(q, "before"), limit: Math.min(numberOf(q, "limit") ?? CHAT_PAGE, CHAT_PAGE) }));
  if (avatar) return picture(await link.avatar(avatar[1]!));
  if (photo) return picture(await link.photo(photo[1]!, Number(photo[2])));
  return notFound();
}

async function change(req: Request, path: string, given: unknown): Promise<Response> {
  const { link } = ownChats;
  if (req.method === "DELETE") return Response.json(await link.unlink(new URL(req.url).searchParams.get("app") === "1"));
  const body = given ?? {};
  if (!isObject(body)) throw badRequest("Expected a JSON object.");
  if (path === LINK) return Response.json(await link.link(body));
  if (path === PASSWORD) return Response.json(link.password(body.password));
  const [, id, action] = ACTION.exec(path) as unknown as [string, string, string];
  if (action === "send") return Response.json(await link.send(id, body));
  if (!Number.isSafeInteger(body.upTo) || (body.upTo as number) < 0) throw badRequest("upTo: expected a whole number");
  return Response.json(await link.read(id, body.upTo as number));
}

/** A body `checkWrite` refused, with its code; the other refusals stay as every route words them. */
async function bodyRefusal(res: Response): Promise<Response> {
  if (res.status === 413) return problem("too-long", "This message is too long.");
  if (res.status !== 400 && res.status !== 415) return res;
  return problem("bad-request", ((await res.json()) as { error: string }).error, res.status);
}

export const chatsModule: ApiModule = {
  matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
  isWrite: (method, p) => isWrite(method, clean(p)),
  read: (_db, url, req, session, port) => guarded(req, session, port ?? 0, () => read(clean(url.pathname), url.searchParams)),
  write(req, _db, pathname, session, port) {
    const path = clean(pathname);
    return guarded(req, session, port, async () => {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, path), maxBytes: BODY_MAX_BYTES });
      return checked.ok ? change(req, path, checked.body) : bodyRefusal(checked.res);
    });
  },
};

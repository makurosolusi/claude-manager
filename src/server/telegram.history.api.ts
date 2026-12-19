import { join } from "node:path";
import { HostDownError, hostCall, type CallOptions } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { telegramDir } from "../telegram/telegram.db.ts";
import { readDashboardKey } from "../telegram/telegram.dashkey.ts";
import { SEND_TEXT_MAX } from "../telegram/telegram.send.ts";
import type { TgHistoryPage } from "../telegram/telegram.verbs.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { deviceOf } from "./devices.store.ts";
import { fileResponse, rangeAsk } from "./files.download.range.ts";
import { checkAsset } from "./notes.privacy.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { isPrivacy, maskDeep } from "./privacy.state.ts";
import { hostFailure, localOnly, ownerPlace } from "./telegram.api.guard.ts";
import type { TelegramHostCaller } from "./telegram.api.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// The Telegram page: the owner↔bot conversation, its kept media, and a note to the owner's phone (docs/plans/telegram-page-t565.md §2-3).
// The owner's alone: an agent gets 403; this computer, the owner's ssh tunnel and a paired device are let in, anything else gets localOnly().
//   GET  /api/telegram/messages?before|after|limit|q   TgHistoryPage (no-store); host down: 200 { hostDown: true, messages: [], ... }
//   POST /api/telegram/messages { text }               { status: "queued" | "not-linked" }; text is never logged
//   GET  /api/telegram/media/<id>.<ext>                the kept copy (Range/206), same-origin page or token; hidden in privacy mode

export const MESSAGES_PATH = "/api/telegram/messages";
const MEDIA_PREFIX = "/api/telegram/media/";
/** A kept copy's name: the history row id and an extension from the fixed list; nothing else from the client reaches the path. */
const MEDIA_NAME = /^\d{1,12}\.(png|jpg|webp|gif|mp4|webm)$/;
const MEDIA_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", webm: "video/webm" };
const MEDIA_HEADERS = { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'", "Cache-Control": "private, max-age=86400" };
const NO_STORE = { "Cache-Control": "no-store" };
const FORBIDDEN = 403;
const HOST_DOWN_PAGE: TgHistoryPage = { hostDown: true, messages: [], queued: [], linked: false, bot: null, more: false };
/** The whole-number query parameters `telegram.history` takes. */
const NUMBER_PARAMS = ["before", "after", "limit"] as const;

/** Refuses a caller that is not the owner: an agent (403), or a place that is neither this computer, the ssh tunnel nor a paired device. */
export function refuseTelegramPage(req: Request, port: number): Response | null {
  if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, "An agent may not read or write the owner's Telegram conversation: use `telegram send` instead");
  if (ownerPlace(req, port) || deviceOf(req)) return null;
  return localOnly();
}

/** The `telegram.history` args from the query string, or a 400. */
function historyArgs(url: URL): Record<string, unknown> | Response {
  const args: Record<string, unknown> = {};
  for (const name of NUMBER_PARAMS) {
    const raw = url.searchParams.get(name);
    if (raw === null) continue;
    if (!/^\d{1,15}$/.test(raw)) return fail(STATUS.badRequest, `${name}: expected a whole number`);
    args[name] = Number(raw);
  }
  const q = url.searchParams.get("q");
  if (q !== null && q.trim()) args.q = q;
  return args;
}

/** GET /api/telegram/media/<name>: 404 for a name outside MEDIA_NAME or a copy that is no longer kept. */
async function media(name: string, req: Request): Promise<Response> {
  const m = MEDIA_NAME.exec(name);
  if (!m) return fail(STATUS.notFound, "no such media");
  const abs = join(telegramDir(), "media", name);
  const file = Bun.file(abs);
  if (!(await file.exists())) return fail(STATUS.notFound, "media not kept");
  return fileResponse({ abs, size: file.size, mtimeMs: file.lastModified }, rangeAsk(req.headers), { ...MEDIA_HEADERS, "Content-Type": MEDIA_TYPES[m[1]!]! });
}

/** The module, with the host caller and the dashboard key injectable for tests. */
export function makeTelegramHistoryModule(call: TelegramHostCaller, readKey: () => Promise<string | null> = readDashboardKey): ApiModule {
  /** Both verbs need this boot's dashboard key: the host refuses them without it. */
  const verb = async (v: HostCall["verb"], args: Record<string, unknown>, opts?: CallOptions) => {
    const key = await readKey();
    return call({ verb: v, args: { ...args, ...(key ? { key } : {}) } } as HostCall, opts);
  };

  async function messages(url: URL): Promise<Response> {
    const args = historyArgs(url);
    if (args instanceof Response) return args;
    try {
      const page = (await verb("telegram.history", args)) as TgHistoryPage;
      return Response.json(isPrivacy() ? maskDeep(page) : page, { headers: NO_STORE });
    } catch (err) {
      if (err instanceof HostDownError) return Response.json(HOST_DOWN_PAGE, { headers: NO_STORE });
      return hostFailure(err, `GET ${MESSAGES_PATH}`);
    }
  }

  return {
    matches: (p) => trim(p) === MESSAGES_PATH || p.startsWith(MEDIA_PREFIX),
    isWrite: (method, p) => method === "POST" && trim(p) === MESSAGES_PATH,
    async read(_db, url, req, session, port) {
      const isMedia = url.pathname.startsWith(MEDIA_PREFIX);
      const denied = isMedia ? checkAsset(req, session) : checkRead(req, session);
      if (denied) return denied;
      const refused = refuseTelegramPage(req!, port ?? 0);
      if (refused) return refused;
      return isMedia ? media(url.pathname.slice(MEDIA_PREFIX.length), req!) : messages(url);
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: req.method === "POST" && trim(pathname) === MESSAGES_PATH });
      if (!checked.ok) return checked.res;
      const refused = refuseTelegramPage(req, port);
      if (refused) return refused;
      const text = (checked.body as { text?: unknown } | undefined)?.text;
      if (typeof text !== "string" || !text.trim()) return fail(STATUS.badRequest, "text: required");
      if (text.length > SEND_TEXT_MAX) return fail(STATUS.badRequest, `text: ${text.length} characters; the limit is ${SEND_TEXT_MAX}`);
      try {
        return Response.json(await verb("telegram.note", { text }));
      } catch (err) {
        return hostFailure(err, `POST ${MESSAGES_PATH}`);
      }
    },
  };
}

export const telegramHistoryModule: ApiModule = makeTelegramHistoryModule((req, opts) => hostCall(req, opts));

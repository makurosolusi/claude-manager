import type { Server } from "bun";
import type { BotInfo, TgMessage, TgUpdate } from "../src/telegram/telegram.types.ts";

// A fake Telegram Bot API on an ephemeral loopback port, so no test touches the real network. Pass `fake.url` as the
// `baseUrl` parameter of `createTgApi` (H1: a function parameter, never config or env). It serves
// POST|GET /bot<token>/<method> with JSON, urlencoded or multipart parameters, and answers like Telegram:
// `{ ok: true, result }` or `{ ok: false, error_code, description, parameters? }`.

/** One request the fake received. File parts of a multipart body are kept as `File`. */
export interface FakeCall {
  method: string;
  token: string;
  params: Record<string, unknown>;
}

/** A scripted reply: an error (`code` + `description`, 429 with `retryAfter`) or a raw result. */
export type FakeError = { code: number; description: string; retryAfter?: number };
export type FakeReply = FakeError | { result: unknown };

/** Scripted errors as Telegram sends them. */
export const fakeError = {
  unauthorized: (): FakeError => ({ code: 401, description: "Unauthorized" }),
  notFound: (): FakeError => ({ code: 404, description: "Not Found" }),
  conflict: (): FakeError => ({ code: 409, description: "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running" }),
  tooMany: (retryAfter: number): FakeError => ({ code: 429, description: `Too Many Requests: retry after ${retryAfter}`, retryAfter }),
  parse: (): FakeError => ({ code: 400, description: "Bad Request: can't parse entities: Unsupported start tag \"x\" at byte offset 0" }),
  server: (): FakeError => ({ code: 502, description: "Bad Gateway" }),
};

export interface FakeTelegramOptions {
  /** The token the fake accepts; any other gets 401. */
  token?: string;
  bot?: BotInfo;
  /** Milliseconds per second of getUpdates `timeout`, so a long poll stays short in tests. Default 1000. */
  msPerSecond?: number;
}

export interface FakeTelegram {
  /** Base URL to pass as `baseUrl` (no trailing slash). */
  url: string;
  token: string;
  bot: BotInfo;
  calls: FakeCall[];
  callsTo(method: string): FakeCall[];
  /** Queues an update (update_id assigned) and wakes a waiting getUpdates. */
  pushUpdate(u: Omit<TgUpdate, "update_id">): TgUpdate;
  /** A private-chat text message from `from` as an update. */
  pushText(from: { id: number; first_name: string; username?: string }, text: string): TgUpdate;
  /** The next calls of `method` get these replies, in order, before normal service resumes. */
  script(method: string, ...replies: FakeReply[]): void;
  /** A webhook is set: getUpdates answers 409 until deleteWebhook. */
  setWebhook(on: boolean): void;
  /** Revoke the token: every call answers 401 from now on. */
  revoke(): void;
  /** Ends waiting long polls with no updates and closes the server. */
  stop(): Promise<void>;
}

const MAX_TEXT = 4096;
const MAX_CAPTION = 1024;
/** Length as the Bot API counts it: with parse_mode HTML, after entity parsing (tags out, an entity is one character). */
const shown = (text: string, mode: unknown): number => (mode === "HTML" ? text.replace(/<[^>]*>/g, "").replace(/&(?:#\d+|[a-z]+);/g, "x").length : text.length);
const MAX_DOCUMENT = 50 * 1024 * 1024;
const DEFAULT_TOKEN = "123456789:AAtestTOKENtestTOKENtestTOKENtest12"; // test-only

async function readParams(req: Request, url: URL): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = Object.fromEntries(url.searchParams);
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) return { ...out, ...((await req.json()) as Record<string, unknown>) };
  if (type.includes("multipart/form-data") || type.includes("application/x-www-form-urlencoded")) {
    for (const [k, v] of (await req.formData()).entries()) out[k] = typeof v === "string" ? jsonOrText(v) : v;
  }
  return out;
}

/** Form fields that hold JSON (reply_markup, allowed_updates, commands) are parsed, as Telegram does. */
function jsonOrText(v: string): unknown {
  if (!/^[[{]/.test(v)) return v;
  try {
    return JSON.parse(v);
  } catch (err) {
    throw new Error(`fake telegram: form field is not JSON: ${(err as Error).message}`, { cause: err });
  }
}

const ok = (result: unknown) => Response.json({ ok: true, result });
const fail = (r: FakeError) =>
  Response.json({ ok: false, error_code: r.code, description: r.description, ...(r.retryAfter !== undefined ? { parameters: { retry_after: r.retryAfter } } : {}) }, { status: r.code });

/** Starts a fake Bot API on 127.0.0.1 with an ephemeral port. Always `await fake.stop()` in afterEach. */
export function startFakeTelegram(o: FakeTelegramOptions = {}): FakeTelegram {
  const token = o.token ?? DEFAULT_TOKEN;
  const bot: BotInfo = o.bot ?? { id: Number(token.split(":")[0]), username: "fake_owner_bot", name: "Fake Bot" };
  const msPerSecond = o.msPerSecond ?? 1000;
  const calls: FakeCall[] = [];
  const scripts = new Map<string, FakeReply[]>();
  let updates: TgUpdate[] = [];
  let nextUpdateId = 1;
  let nextMessageId = 1;
  let webhook = false;
  let revoked = false;
  const waiters = new Set<() => void>();
  const wake = () => { for (const w of [...waiters]) w(); };

  const message = (chatId: unknown, extra: Partial<TgMessage>): TgMessage => ({
    message_id: nextMessageId++, chat: { id: Number(chatId), type: "private" }, date: Math.floor(Date.now() / 1000),
    from: { id: bot.id, is_bot: true, first_name: bot.name, username: bot.username }, ...extra,
  });

  async function getUpdates(p: Record<string, unknown>): Promise<Response> {
    if (webhook) return fail({ code: 409, description: "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first" });
    const offset = Number(p.offset ?? 0);
    if (offset > 0) updates = updates.filter((u) => u.update_id >= offset); // confirmed updates are gone, as on Telegram
    const ready = () => updates.slice(0, Number(p.limit ?? 100));
    const waitMs = Number(p.timeout ?? 0) * msPerSecond;
    if (!ready().length && waitMs > 0) {
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); waiters.delete(done); resolve(); };
        const timer = setTimeout(done, waitMs);
        waiters.add(done);
      });
    }
    return ok(ready());
  }

  function serve(method: string, p: Record<string, unknown>): Response | Promise<Response> {
    switch (method) {
      case "getMe":
        return ok({ id: bot.id, is_bot: true, first_name: bot.name, username: bot.username, can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false });
      case "getUpdates":
        return getUpdates(p);
      case "deleteWebhook":
        webhook = false;
        return ok(true);
      case "setMyCommands":
        return Array.isArray(p.commands) ? ok(true) : fail({ code: 400, description: "Bad Request: parameter \"commands\" is required" });
      case "answerCallbackQuery":
        return p.callback_query_id ? ok(true) : fail({ code: 400, description: "Bad Request: query is too old and response timeout expired or query ID is invalid" });
      case "sendMessage": {
        const text = typeof p.text === "string" ? p.text : "";
        if (!p.chat_id) return fail({ code: 400, description: "Bad Request: chat_id is empty" });
        if (!text) return fail({ code: 400, description: "Bad Request: message text is empty" });
        if (shown(text, p.parse_mode) > MAX_TEXT) return fail({ code: 400, description: "Bad Request: message is too long" });
        return ok(message(p.chat_id, { text }));
      }
      case "sendPhoto": {
        if (!p.chat_id) return fail({ code: 400, description: "Bad Request: chat_id is empty" });
        if (!(p.photo instanceof Blob) && typeof p.photo !== "string") return fail({ code: 400, description: "Bad Request: there is no photo in the request" });
        const caption = typeof p.caption === "string" ? p.caption : undefined;
        if (caption && shown(caption, p.parse_mode) > MAX_CAPTION) return fail({ code: 400, description: "Bad Request: message caption is too long" });
        return ok({ ...message(p.chat_id, caption ? { caption } : {}), photo: [{ file_id: `photo-${nextMessageId}`, width: 1, height: 1 }] });
      }
      case "sendVideo":
      case "sendAnimation": {
        const field = method === "sendVideo" ? "video" : "animation";
        if (!p.chat_id) return fail({ code: 400, description: "Bad Request: chat_id is empty" });
        if (!(p[field] instanceof Blob)) return fail({ code: 400, description: `Bad Request: there is no ${field} in the request` });
        if ((p[field] as Blob).size > MAX_DOCUMENT) return fail({ code: 413, description: "Request Entity Too Large" });
        const caption = typeof p.caption === "string" ? p.caption : undefined;
        if (caption && shown(caption, p.parse_mode) > MAX_CAPTION) return fail({ code: 400, description: "Bad Request: message caption is too long" });
        return ok({ ...message(p.chat_id, caption ? { caption } : {}), [field]: { file_id: `${field}-${nextMessageId}` } });
      }
      case "sendChatAction":
        return p.chat_id && p.action ? ok(true) : fail({ code: 400, description: "Bad Request: chat_id or action is empty" });
      case "editMessageReplyMarkup":
        return p.chat_id && p.message_id ? ok(true) : fail({ code: 400, description: "Bad Request: chat_id or message_id is empty" });
      case "sendVoice": {
        if (!p.chat_id) return fail({ code: 400, description: "Bad Request: chat_id is empty" });
        if (!(p.voice instanceof Blob)) return fail({ code: 400, description: "Bad Request: there is no voice in the request" });
        return ok({ ...message(p.chat_id, {}), voice: { file_id: `voice-${nextMessageId}` } });
      }
      case "sendDocument": {
        if (!p.chat_id) return fail({ code: 400, description: "Bad Request: chat_id is empty" });
        if (!(p.document instanceof Blob) && typeof p.document !== "string") return fail({ code: 400, description: "Bad Request: there is no document in the request" });
        if (p.document instanceof Blob && p.document.size > MAX_DOCUMENT) return fail({ code: 413, description: "Request Entity Too Large" });
        const caption = typeof p.caption === "string" ? p.caption : undefined;
        if (caption && shown(caption, p.parse_mode) > MAX_CAPTION) return fail({ code: 400, description: "Bad Request: message caption is too long" });
        return ok({ ...message(p.chat_id, caption ? { caption } : {}), document: { file_id: `doc-${nextMessageId}`, file_name: p.document instanceof File ? p.document.name : "file" } });
      }
      default:
        return fail(fakeError.notFound());
    }
  }

  const server: Server<undefined> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const m = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(url.pathname);
      if (!m) return fail({ code: 404, description: "Not Found" });
      const [, callToken, method] = m as unknown as [string, string, string];
      const params = await readParams(req, url);
      calls.push({ method, token: callToken, params });
      if (revoked || callToken !== token) return fail(fakeError.unauthorized());
      const scripted = scripts.get(method)?.shift();
      if (scripted) return "result" in scripted ? ok(scripted.result) : fail(scripted);
      return serve(method, params);
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    token,
    bot,
    calls,
    callsTo: (method) => calls.filter((c) => c.method === method),
    pushUpdate(u) {
      const update = { ...u, update_id: nextUpdateId++ } as TgUpdate;
      updates.push(update);
      wake();
      return update;
    },
    pushText(from, text) {
      return this.pushUpdate({ message: { message_id: nextMessageId++, from: { is_bot: false, ...from }, chat: { id: from.id, type: "private" }, date: Math.floor(Date.now() / 1000), text } });
    },
    script(method, ...replies) {
      scripts.set(method, [...(scripts.get(method) ?? []), ...replies]);
    },
    setWebhook(on) {
      webhook = on;
    },
    revoke() {
      revoked = true;
    },
    async stop() {
      wake(); // woken long polls answer [] first; a graceful stop then waits for those replies
      await server.stop();
    },
  };
}

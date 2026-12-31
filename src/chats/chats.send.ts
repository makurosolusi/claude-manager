import type { FileDownloadLocation, Message } from "@mtcute/core";
import { sniffImage } from "../workspace.image.ts";
import type { Call, Feed } from "./chats.feed.ts";
import { ChatsFail, troubleOf } from "./chats.mtcute.ts";
import { CHAT_TEXT_MAX, type ChatMessage } from "./chats.types.ts";

// Sending exactly once, and fetching pictures. Both on top of the feed, both in memory only.

/** Answers kept for a second press of the same key. */
const KEYS_MAX = 200;
/** How far back a message that was already sent is looked for: Telegram's biggest page. */
const LOOK_BACK = 100;
const KEY = /^[0-9a-f]{32}$/;
const badRequest = (why: string) => new ChatsFail("bad-request", why);
const noMessage = () => new ChatsFail("no-message", "This message is no longer there.");

/** The page's key as Telegram's random id, a signed 64-bit number that is never 0. The same key is the same id, for ever. */
export const randomIdOf = (key: string): bigint => BigInt.asIntN(64, BigInt(`0x${key.slice(0, 16)}`)) || 1n;

export function createSender(feed: Feed, call: Call) {
  /** `what`: a key belongs to one message; the same key with other words is a fault of the page. */
  const keys = new Map<string, { what: string; answer: Promise<ChatMessage> }>();

  async function send(id: string, text: string, key: string, re: number | undefined): Promise<ChatMessage> {
    const chat = feed.chat(id).ctx.chat;
    let handed = false, over = false;
    return call(async (client) => {
      if (re !== undefined && !feed.has(id, re) && !(await client.messages(chat, [re]))[0]) throw noMessage();
      if (over) throw noMessage(); // told as not sent meanwhile: it must not go out later. Nobody hears this one.
      let m: Message | undefined;
      try {
        handed = true;
        m = await client.send(chat, text, { re, randomId: randomIdOf(key) });
      } catch (err) {
        if (troubleOf(err).kind !== "duplicate") throw err;
        // An earlier try did arrive, only its answer was lost.
        m = (await client.history(chat, { limit: LOOK_BACK })).find((x) => (x.isOutgoing || feed.chat(id).ctx.self) && x.text === text.trim());
        if (!m) throw new ChatsFail("unsure", "This message was sent, but it can't be shown here. Look in Telegram.");
      }
      return feed.sent(m, client);
    }).catch((err: unknown) => {
      over = true;
      // No answer for a message that was handed over: it may be there. The same key again finds out.
      if (handed && (err instanceof ChatsFail ? err.code : troubleOf(err).kind) === "offline") throw new ChatsFail("unsure", "Telegram did not answer in time. This message may have been sent.");
      throw err;
    });
  }

  return {
    async send(id: string, body: { text?: unknown; key?: unknown; re?: unknown }): Promise<ChatMessage> {
      const { text, key, re } = body;
      if (typeof text !== "string") throw badRequest("text: expected a string");
      if (typeof key !== "string" || !KEY.test(key)) throw badRequest("key: expected 32 hex digits");
      if (re !== undefined && (!Number.isSafeInteger(re) || (re as number) < 1)) throw badRequest("re: expected a message's number");
      if (!text.trim()) throw new ChatsFail("empty", "There is nothing to send.");
      if (text.length > CHAT_TEXT_MAX) throw new ChatsFail("too-long", `A message can have ${CHAT_TEXT_MAX} characters.`);
      const what = JSON.stringify([id, text, re]);
      const before = keys.get(key);
      if (before) {
        if (before.what !== what) throw badRequest("key: already used for another message");
        return before.answer;
      }
      if (!feed.chat(id).row.canSend) throw new ChatsFail("no-write", "You can't write in this conversation.");
      const answer = send(id, text, key, re as number | undefined);
      keys.set(key, { what, answer });
      if (keys.size > KEYS_MAX) keys.delete(keys.keys().next().value!);
      try {
        return await answer;
      } catch (err) {
        // Tried again with the same random id: if this one arrives after all, Telegram refuses the second.
        if (keys.get(key)?.answer === answer) keys.delete(key);
        throw err;
      }
    },
    clear: () => keys.clear(),
  };
}

// ---------------------------------------------------------------- pictures

export interface Picture { bytes: Uint8Array; type: string }
const DOWNLOADS_AT_ONCE = 3;
const AVATARS_MAX = 200;
const PHOTO_BYTES_MAX = 16 * 1024 ** 2;

/** Kept while the total weight fits; the one not looked at for longest goes first. */
function shelf(max: number, weigh: (p: Picture) => number) {
  const kept = new Map<string, Picture>();
  let total = 0;
  const drop = (key: string) => {
    const p = kept.get(key);
    if (p) total -= weigh(p);
    kept.delete(key);
  };
  const put = (key: string, p: Picture) => {
    drop(key);
    if (weigh(p) > max) return;
    kept.set(key, p);
    total += weigh(p);
    while (total > max) drop(kept.keys().next().value!);
  };
  return {
    put,
    get(key: string): Picture | null {
      const p = kept.get(key);
      if (p) put(key, p);
      return p ?? null;
    },
    clear() {
      kept.clear();
      total = 0;
    },
  };
}

export function createPictures(feed: Feed, call: Call) {
  const avatars = shelf(AVATARS_MAX, () => 1);
  const photos = shelf(PHOTO_BYTES_MAX, (p) => p.bytes.length);
  const coming = new Map<string, Promise<Picture>>();
  const queue: (() => void)[] = [];
  let running = 0;

  async function inTurn<T>(fn: () => Promise<T>): Promise<T> {
    if (running >= DOWNLOADS_AT_ONCE) await new Promise<void>((go) => queue.push(go)); // the one that ends hands over its place
    else running++;
    try {
      return await fn();
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  }

  function fetched(key: string, from: ReturnType<typeof shelf>, load: () => Promise<Uint8Array>): Promise<Picture> {
    const had = from.get(key);
    if (had) return Promise.resolve(had);
    const already = coming.get(key);
    if (already) return already;
    const p = inTurn(load).then((bytes) => {
      const type = sniffImage(bytes)?.mediaType;
      if (!type) throw noMessage();
      const picture = { bytes, type };
      // Not after he unlinked meanwhile.
      if (coming.get(key) === p) from.put(key, picture);
      return picture;
    }).finally(() => { if (coming.get(key) === p) coming.delete(key); });
    coming.set(key, p);
    return p;
  }

  return {
    avatar(id: string): Promise<Picture> {
      const { row, avatarAt } = feed.chat(id);
      if (!avatarAt || !row.avatar) return Promise.reject(new ChatsFail("no-message", "This conversation has no picture."));
      return fetched(row.avatar, avatars, () => call((c) => c.picture(avatarAt)));
    },
    photo(id: string, seq: number): Promise<Picture> {
      feed.chat(id); // unknown: refused before Telegram is asked
      const get = (fresh: boolean) => call(async (c) => {
        const at: FileDownloadLocation | null = await feed.photoAt(id, seq, c, fresh);
        if (!at) throw noMessage();
        try {
          return await c.picture(at);
        } catch (err) {
          if (fresh || troubleOf(err).kind !== "stale-file") throw err;
          return null; // where it was is only valid for some hours
        }
      });
      return fetched(`${id}/${seq}`, photos, async () => (await get(false)) ?? (await get(true)) ?? new Uint8Array());
    },
    clear(): void {
      avatars.clear();
      photos.clear();
      coming.clear();
    },
  };
}

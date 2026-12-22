import type { Database } from "bun:sqlite";
import type { Contact } from "../peers/peers.contacts.ts";
import { ensureIdentity } from "../peers/peers.identity.ts";
import { ctxDir, expectOk, relayCall, type PeersCtx } from "../peers/peers.relay.ts";
import type { Envelope, Identity } from "../peers/peers.types.ts";
import { makeHello, newMessageId, PeopleCryptoError, sealChunk, sealContent, sealControl } from "./people.crypto.ts";
import { helloDue, helloRow, offerKeys, peerKeysFresh, takePeerKeys } from "./people.db.ts";
import { applyCancel, chunkSent, fileRow, missingOf, movingFiles, nextChunk, readChunk, resendUnconfirmed, unconfirmed, type FileRow } from "./people.files.ts";
import {
  contentToSeal, noteSent, outAccepted, outDropped, outQueue, outRetryAt, outSealed, queueControl, queueReceipts, resealUndelivered, sentSince, type OutRow,
} from "./people.out.ts";
import { noteName } from "./people.store.ts";
import type { Control, FilePause } from "./people.types.ts";

// Sending of the people chat: what the queue holds goes to the relay as sealed envelopes, text and control frames first, file chunks
// after. The relay counts 300 messages an hour and 2,000 a day per device, for this chat and the managers together: chunks stop at 240
// and 1,600, everything of this chat at 280 and 1,900, so a manager's message always finds room. No text, file name or key is logged.

const MINUTE_MS = 60_000, HOUR_MS = 3_600_000, DAY_MS = 86_400_000;
export const CHUNKS_PER_HOUR = 240, CHUNKS_PER_DAY = 1600;
export const ALL_PER_HOUR = 280, ALL_PER_DAY = 1900;
/** Chunks of one file given to the relay and not confirmed yet: it keeps at most 200 messages per pair. */
export const CHUNK_WINDOW = 40;
/** Envelopes per request, and chunks per request: a text written meanwhile waits for one small request only. */
const BATCH = 20, CHUNK_BATCH = 5;
/** After the relay said "too many" nothing of this chat is sent for this long. */
export const REST_MS = 5 * MINUTE_MS;
/** The mailbox of one contact is full, or the relay is. */
const FULL_REST_MS = MINUTE_MS;
/** Presence is read from the relay every 10 minutes (peers.host.ts), so "online" is known with that delay. */
export const SEEN_RECENTLY_MS = 15 * MINUTE_MS;
/** A file whose receiver confirmed nothing new for this long, though online: its unconfirmed chunks go out again. */
const STUCK_MS = HOUR_MS;
const NEVER = new Set(["not-linked", "invalid", "too-large"]);
const REST_KEY = "rest-until";

export interface SendCtx extends PeersCtx { now?: () => number }
/** What the loop remembers between rounds; losing it costs an hour's wait at most. */
export interface SendState { fullUntil: Map<string, number>; progress: Map<string, { missing: number; at: number }> }
export const newSendState = (): SendState => ({ fullUntil: new Map(), progress: new Map() });
/** `more`: call again at once. `changed`: something the page shows is different. */
export interface RoundResult { more: boolean; changed: boolean }

const restUntil = (db: Database): number => Number((db.query("SELECT value FROM meta WHERE key = ?").get(REST_KEY) as { value: string } | null)?.value ?? 0);
const rest = (db: Database, until: number): void => void db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(REST_KEY, String(until));

/** How many envelopes may go out now: of any kind, and how many of those may be chunks. */
function allowance(db: Database, now: number): { all: number; chunks: number } {
  const used = (span: number) => [sentSince(db, "chunk", now - span), sentSince(db, "other", now - span)] as const;
  const [[ch, oh], [cd, od]] = [used(HOUR_MS), used(DAY_MS)];
  const all = Math.max(0, Math.min(ALL_PER_HOUR - ch - oh, ALL_PER_DAY - cd - od));
  return { all, chunks: Math.max(0, Math.min(all, CHUNKS_PER_HOUR - ch, CHUNKS_PER_DAY - cd)) };
}

/** Why a moving file of this contact stands still, for `chatPage`; worked out from the database, so the server can ask too. */
export function pausesOf(db: Database, c: { device: string; lastSeen: number | null }, now: number): (fileId: string) => FilePause | null {
  const nth = (n: number, span: number): number | null =>
    (db.query("SELECT at FROM sent WHERE kind = 'chunk' AND at > ? ORDER BY at DESC LIMIT 1 OFFSET ?").get(now - span, n - 1) as { at: number } | null)?.at ?? null;
  const away = c.lastSeen === null || now - c.lastSeen >= SEEN_RECENTLY_MS;
  return (fileId) => {
    const f = fileRow(db, fileId);
    if (!f || f.device !== c.device || f.state !== "moving") return null;
    if (!f.mine) return away ? { why: "offline", until: null } : null;
    if (away && unconfirmed(f) >= CHUNK_WINDOW) return { why: "offline", until: null };
    const [day, hour, resting] = [nth(CHUNKS_PER_DAY, DAY_MS), nth(CHUNKS_PER_HOUR, HOUR_MS), restUntil(db)];
    if (day !== null) return { why: "day", until: day + DAY_MS };
    if (hour !== null) return { why: "hour", until: hour + HOUR_MS };
    return resting > now ? { why: "hour", until: resting } : null;
  };
}

/** One envelope on its way and what to do with the relay's answer. */
interface Item { env: Envelope; kind: "chunk" | "other"; device: string; ok: () => void; never: () => void; later: () => void }

/** Hands envelopes to the relay and applies each answer. True: it took some and wants more. Throws a RelayError when it can't be reached; nothing is lost then. */
async function post(ctx: SendCtx, db: Database, st: SendState, items: Item[], now: number): Promise<boolean> {
  for (const i of items) noteSent(db, i.kind, now); // counted before: an answer that never comes may still have used the allowance
  const r = await relayCall(ctx, "POST", "/messages", { messages: items.map(({ env: { id, to, v, n, ct } }) => ({ id, to, v, n, ct })) });
  const body = r.status === 429 ? r.body : expectOk(r, "relay send");
  const results = (Array.isArray(body?.results) ? body.results : []) as { id?: string; ok?: boolean; error?: string }[];
  let tired = r.status === 429, took = false;
  items.forEach((item, i) => {
    const a = results[i];
    if (!a || a.id !== item.env.id) return item.later();
    if (a.ok) return (took = true), item.ok();
    if (NEVER.has(a.error ?? "")) return (took = true), item.never();
    if (a.error === "rate-limited" || a.error === "sender-quota") tired = true;
    else st.fullUntil.set(item.device, now + FULL_REST_MS); // the queue of this contact or of the relay is full
    item.later();
  });
  if (tired) rest(db, now + REST_MS);
  return took && !tired;
}

/** Queues what a contact is owed: our keys, receipts, and messages that have to be sealed again. */
async function prepare(db: Database, me: Identity, c: Contact, now: number): Promise<void> {
  noteName(db, c.deviceId, c.name);
  if (helloDue(db, c.deviceId, now)) {
    const h = await makeHello(me, c, await offerKeys(db, c.deviceId, now));
    db.query(`DELETE FROM out WHERE device = ? AND kind = 'control' AND body LIKE '{"t":"hello",%'`).run(c.deviceId); // one that never got out is outdated
    queueControl(db, c.deviceId, h);
  }
  if (helloRow(db, c.deviceId)?.caps == null) return; // nothing but our hello goes out before theirs came
  queueReceipts(db, c.deviceId);
  if (c.lastSeen !== null && now - c.lastSeen < SEEN_RECENTLY_MS) resealUndelivered(db, c.deviceId, now);
}

/** Seals one queued message; null when it has to wait for the contact's keys, "drop" when it can never go. */
async function sealMessage(ctx: SendCtx, db: Database, me: Identity, c: Contact, o: OutRow, now: number): Promise<Envelope | "drop" | null> {
  if (!peerKeysFresh(db, c.deviceId, now)) return null; // also for one that is sealed: they may have deleted those keys meanwhile
  if (o.envelope) return JSON.parse(o.envelope) as Envelope;
  const content = contentToSeal(db, c.deviceId, o.id);
  const caps = JSON.parse(helloRow(db, c.deviceId)?.caps ?? "[]") as string[];
  if (!content || !caps.includes(content.file ? "file" : "text")) return "drop";
  const keys = takePeerKeys(db, c.deviceId, now);
  if (!keys) return null;
  try {
    const env = await sealContent(me, c, o.id, content, keys);
    outSealed(db, o.seq, env);
    return env;
  } catch (err) {
    if (!(err instanceof PeopleCryptoError)) throw err;
    ctx.log?.(`people chat: a message can't be sealed: ${err.message}`);
    return "drop";
  }
}

/** The queued messages and control frames of a contact that can go now, in order. */
async function queued(ctx: SendCtx, db: Database, me: Identity, c: Contact, max: number, now: number): Promise<{ items: Item[]; dropped: boolean }> {
  const items: Item[] = [];
  const known = helloRow(db, c.deviceId)?.caps != null;
  let messagesWait = false, dropped = false;
  for (const o of outQueue(db, c.deviceId, 200)) {
    if (items.length >= max) break;
    const isHello = o.kind === "control" && (JSON.parse(o.body!) as Control).t === "hello";
    if ((!known && !isHello) || (o.kind === "msg" && messagesWait)) continue;
    if (o.next_at > now) {
      messagesWait ||= o.kind === "msg"; // a later message never overtakes an earlier one
      continue;
    }
    const env = o.kind === "msg" ? await sealMessage(ctx, db, me, c, o, now) : await sealControl(me, c, o.id, JSON.parse(o.body!) as Control);
    if (env === null) messagesWait = true;
    else if (env === "drop") outDropped(db, o.seq), (dropped = true);
    else items.push({ env, kind: "other", device: c.deviceId, ok: () => outAccepted(db, o.seq, now), never: () => outDropped(db, o.seq), later: () => outRetryAt(db, o.seq, now + FULL_REST_MS) });
  }
  return { items, dropped };
}

/** True once the relay has the message that announces this file: before that the receiver could not open a chunk. A file without a message was announced before that was deleted here. */
const announced = (db: Database, f: FileRow): boolean =>
  db.query("SELECT 1 FROM messages WHERE device = ? AND mine = 1 AND file = ? AND state IN ('waiting', 'failed')").get(f.device, f.id) === null;

/** Up to `max` chunks for a contact: its oldest file first, never more than CHUNK_WINDOW unconfirmed. */
async function chunks(ctx: SendCtx, db: Database, st: SendState, me: Identity, c: Contact, max: number, now: number): Promise<Item[]> {
  const items: Item[] = [];
  let room = CHUNK_WINDOW - movingFiles(db, c.deviceId, true).reduce((n, f) => n + unconfirmed(f), 0);
  for (const f of movingFiles(db, c.deviceId, true)) {
    if (!announced(db, f) || f.key === null) continue;
    const missing = missingOf(f).reduce((n, [a, b]) => n + b - a + 1, 0);
    const p = st.progress.get(f.id);
    if (p?.missing !== missing || unconfirmed(f) === 0) st.progress.set(f.id, { missing, at: now });
    else if (now - p.at >= STUCK_MS && c.lastSeen !== null && now - c.lastSeen < SEEN_RECENTLY_MS) {
      room += unconfirmed(f);
      resendUnconfirmed(db, f.id);
      st.progress.set(f.id, { missing, at: now });
    }
    for (let row = fileRow(db, f.id); row && room > 0 && items.length < max; room--) {
      const index = nextChunk(row);
      if (index === null) break;
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        bytes = readChunk(row, index, ctxDir(ctx));
      } catch {
        ctx.log?.(`people chat: file ${f.id} can't be read any more, it is cancelled`);
        applyCancel(db, c.deviceId, f.wire, ctxDir(ctx));
        queueControl(db, c.deviceId, { t: "cancel", id: f.wire });
        break;
      }
      const env = await sealChunk(me, c, newMessageId(), { id: f.wire, key: f.key }, index, bytes);
      // chosen now, written down only once the relay took it
      row.sent[index >> 3]! |= 1 << (index & 7);
      items.push({ env, kind: "chunk", device: c.deviceId, ok: () => chunkSent(db, f.id, index), never: () => void st.fullUntil.set(c.deviceId, now + HOUR_MS), later: () => undefined });
    }
  }
  return items;
}

/** One round for the linked contacts: at most one request with messages, or, when none waits, one with chunks. */
export async function sendRound(ctx: SendCtx, db: Database, contacts: readonly Contact[], st: SendState): Promise<RoundResult> {
  const now = (ctx.now ?? Date.now)();
  const me = await ensureIdentity(ctxDir(ctx));
  for (const c of contacts) await prepare(db, me, c, now);
  const may = allowance(db, now);
  if (restUntil(db) > now || may.all === 0) return { more: false, changed: false };
  const open = contacts.filter((c) => (st.fullUntil.get(c.deviceId) ?? 0) <= now);
  const items: Item[] = [];
  let dropped = false;
  for (const c of open) {
    const q = await queued(ctx, db, me, c, Math.min(BATCH, may.all) - items.length, now);
    items.push(...q.items);
    dropped ||= q.dropped;
  }
  if (items.length) return { more: await post(ctx, db, st, items, now), changed: true };
  for (const c of open) items.push(...(await chunks(ctx, db, st, me, c, Math.min(CHUNK_BATCH, may.chunks) - items.length, now)));
  if (items.length) return { more: await post(ctx, db, st, items, now), changed: dropped };
  return { more: false, changed: dropped };
}

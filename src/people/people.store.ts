import type { Database } from "bun:sqlite";
import { appDir } from "../app.paths.ts";
import { freeDiskBytes } from "../nodes/nodes.disk.ts";
import { cleanDeviceName } from "../peers/peers.identity.ts";
import type { Envelope, Identity } from "../peers/peers.types.ts";
import { newMessageId, openContent, peekFrame, PeopleCryptoError, type PeerKeys } from "./people.crypto.ts";
import { burnOneTimeKey, helloRow, oweHello, ownKeys, renewOneTimeKeys } from "./people.db.ts";
import { addIncomingFile, fileRow, fileView, refuse, restartChunks, type FileRow, type FreeBytes } from "./people.files.ts";
import { isThumb, WIRE_ID_RE, type Opened } from "./people.wire.ts";
import {
  FRAME, KEEP_DAYS, NICKNAME_MAX_CHARS, PAGE_DEFAULT, PAGE_MAX, TEXT_MAX_CHARS,
  type Cap, type ChatAnswer, type ChatLink, type ChatListAnswer, type ChatPatch, type ChatReady, type ChatSummary, type FilePause, type MessageView, type PeopleSettings, type QuoteView, type ReceiptItem, type SendBody, type SendState,
} from "./people.types.ts";

// Messages of the people chat: what was written, what waits to go out, and what the page shows. Every change of a message and of what
// belongs to it (its one-time key, its file, its place in the queue) is one transaction. A deleted message leaves an empty row:
// its id stays known, so the same message delivered again is never shown again. No error here carries text or a file name.

/** 0: shown, 1: shown as "deleted", 2: not shown. */
type Gone = 0 | 1 | 2;
export interface MessageRow {
  seq: number; device: string; mine: number; id: string;
  /** Written (by the writer's clock when plausible), and stored here. `n`: the writer's number in this chat. */
  at: number; arrived: number; n: number; late: number;
  /** Own message: a copy was sealed without a one-time key (people.out.ts `outSealed`). */
  weak: number;
  kind: "msg" | "unknown" | "joined"; text: string; re: string | null; file: string | null;
  state: SendState | null; told: "" | "delivered" | "read"; read_at: number | null; quiet: number; gone: Gone;
}

/** A writing time is believed when it is at most this far ahead of our clock, and not older than a year; else the arrival counts. */
const CLOCK_SLACK_MS = 10 * 60_000;
const WRITTEN_AGO_MAX_MS = 365 * 86_400_000;
/** After this long with their computer online and no hello, their claude-manager is too old. */
const OLD_AFTER_MS = 15 * 60_000;
const PREVIEW_CHARS = 140;
const RANK: Record<SendState, number> = { failed: 0, waiting: 0, sent: 1, delivered: 2, read: 3 };

export const message = (db: Database, device: string, mine: boolean, id: string): MessageRow | null =>
  db.query("SELECT * FROM messages WHERE device = ? AND mine = ? AND id = ?").get(device, mine ? 1 : 0, id) as MessageRow | null;
export const count = (db: Database, sql: string, ...args: (string | number)[]): number => (db.query(sql).get(...args) as { n: number }).n;
export const noMessage =() => refuse("no-message", "This message is not here any more.", "not_found");

// ---------------------------------------------------------------- settings

export const getSettings = (db: Database): PeopleSettings => ({ receipts: (db.query("SELECT value FROM meta WHERE key = 'receipts'").get() as { value: string } | null)?.value !== "off" });
export function saveSettings(db: Database, s: Partial<PeopleSettings>): PeopleSettings {
  if (s?.receipts !== undefined && typeof s.receipts !== "boolean") throw refuse("bad-request", "receipts: expected true or false");
  if (s?.receipts !== undefined) db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('receipts', ?)").run(s.receipts ? "on" : "off");
  return getSettings(db);
}

export function patchChat(db: Database, device: string, p: ChatPatch): void {
  if (!p || typeof p !== "object") throw refuse("bad-request", "Expected nickname, muted or keep.");
  if ((p.nickname !== undefined && typeof p.nickname !== "string") || (p.muted !== undefined && typeof p.muted !== "boolean") || (p.keep !== undefined && !KEEP_DAYS.includes(p.keep))) throw refuse("bad-request", "Expected nickname, muted or keep.");
  const nickname = p.nickname === undefined ? undefined : cleanDeviceName(p.nickname).slice(0, NICKNAME_MAX_CHARS) || null;
  db.transaction(() => {
    db.query("INSERT OR IGNORE INTO chats (device) VALUES (?)").run(device);
    if (nickname !== undefined) db.query("UPDATE chats SET nickname = ? WHERE device = ?").run(nickname, device);
    if (p.muted !== undefined) db.query("UPDATE chats SET muted = ? WHERE device = ?").run(p.muted ? 1 : 0, device);
    if (p.keep !== undefined) db.query("UPDATE chats SET keep = ? WHERE device = ?").run(p.keep, device);
  }).immediate();
}

// ---------------------------------------------------------------- writing

/** Stores the owner's message (or puts a failed one back) as `waiting` and queues it. Returns its id. */
export function addOutgoing(db: Database, device: string, body: SendBody, now: number): string {
  const queue = (id: string) => db.query("INSERT INTO out (device, id, kind) VALUES (?, ?, 'msg')").run(device, id);
  if (body && "retry" in body) {
    db.transaction(() => {
      if (db.query("UPDATE messages SET state = 'waiting' WHERE device = ? AND mine = 1 AND id = ? AND state = 'failed' AND gone = 0").run(device, String(body.retry)).changes !== 1) throw noMessage();
      queue(String(body.retry));
      const { file } = message(db, device, true, String(body.retry))!;
      if (file) restartChunks(db, file);
    }).immediate();
    return String(body.retry);
  }
  if (typeof body?.text !== "string" || (body.file !== undefined && typeof body.file !== "string") || (body.thumb !== undefined && !isThumb(body.thumb))) throw refuse("bad-request", "Expected a text or a file.");
  if (body.text.length > TEXT_MAX_CHARS) throw refuse("too-long", `A message has at most ${TEXT_MAX_CHARS} characters.`);
  if (!body.text.trim() && !body.file) throw refuse("empty", "Write something or add a file.");
  if (body.key !== undefined && !(typeof body.key === "string" && WIRE_ID_RE.test(body.key))) throw refuse("bad-request", "key: expected 8 to 64 of A-Z a-z 0-9 _ -");
  const id = newMessageId();
  return db.transaction(() => {
    const same = body.key ? (db.query("SELECT id FROM messages WHERE device = ? AND client = ?").get(device, body.key) as { id: string } | null) : null;
    if (same) return same.id; // the page asks again because our answer got lost
    if (body.re && !message(db, device, body.re.mine === true, String(body.re.id))) throw noMessage();
    if (body.file && db.query("UPDATE files SET device = ?, state = 'moving', thumb = ?, at = ? WHERE id = ? AND state = 'staged'").run(device, body.thumb ?? null, now, body.file).changes !== 1) {
      throw refuse("no-file", "This file is not here any more. Add it again.", "not_found");
    }
    const n = count(db, "SELECT COALESCE(MAX(n), 0) + 1 AS n FROM messages WHERE device = ? AND mine = 1", device);
    db.query("INSERT INTO messages (device, mine, id, at, arrived, n, client, kind, text, re, file, state) VALUES (?, 1, ?, ?, ?, ?, ?, 'msg', ?, ?, ?, 'waiting')")
      .run(device, id, now, now, n, body.key ?? null, body.text, body.re ? String(body.re.id) : null, body.file ?? null);
    queue(id);
    return id;
  }).immediate();
}

// ---------------------------------------------------------------- receiving

/** new: stored. known: seen before, nothing changed. used: its one-time key was used by another message, refused. no-key: we lack a key it names. */
export type Received = "new" | "known" | "used" | "no-key";
export interface IncomingPlace { dir?: string; free?: FreeBytes }

/**
 * Stores an opened, authentic message and deletes the one-time key it used (`opk`, 0: none), both in one transaction. A copy of a known
 * message, sealed with another key, stores nothing but still uses up that key, or the copy could be opened later. The times come from
 * the sender (sealed) and from this computer; the relay's own time is not used, it could backdate a message into being deleted.
 */
export function storeIncoming(db: Database, device: string, m: { id: string; opk: number; content: Opened }, now: number, o: IncomingPlace = {}): Received {
  return db.transaction((): Received => {
    if (m.opk !== 0 && !burnOneTimeKey(db, device, m.opk)) return "used";
    if (message(db, device, false, m.id)) {
      db.query("UPDATE messages SET told = '' WHERE device = ? AND mine = 0 AND id = ?").run(device, m.id); // they sent it again: our receipt got lost
      return "known";
    }
    const c = m.content;
    const file = c.t === "msg" && c.file ? addIncomingFile(db, device, c.file, now, o.dir ?? appDir(), o.free ?? freeDiskBytes) : null;
    const understood = c.t === "msg" && (!c.file || file !== null);
    const [at, n] = c.t === "msg" ? [c.at > now + CLOCK_SLACK_MS || c.at < now - WRITTEN_AGO_MAX_MS ? now : Math.min(c.at, now), c.n] : [now, 0];
    const late = n > 0 && db.query("SELECT 1 FROM messages WHERE device = ? AND mine = 0 AND n > ?").get(device, n) !== null;
    db.query("INSERT INTO messages (device, mine, id, at, arrived, n, late, kind, text, re, file) VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(device, m.id, at, now, n, late ? 1 : 0, understood ? "msg" : "unknown", understood ? c.text : "", understood ? (c.re ?? null) : null, file);
    if (m.opk === 0) renewOneTimeKeys(db, device, now);
    return "new";
  }).immediate();
}

/** Notes that this contact joined with the owner's code, as an unread row of their chat. It is no message of theirs: `told` is final, so no receipt goes out. False when the row `id` is there already. */
export const storeJoined = (db: Database, device: string, name: string, now: number, id: string): boolean =>
  db.query("INSERT OR IGNORE INTO messages (device, mine, id, at, arrived, kind, text, told) VALUES (?, 0, ?, ?, ?, 'joined', ?, 'read')").run(device, id, now, now, cleanDeviceName(name)).changes === 1;

/** Opens and stores a content frame from a linked, unblocked contact. Throws a PeopleCryptoError when it is not authentic; no key is used up then. */
export async function receiveContent(db: Database, me: Identity, from: PeerKeys, env: Envelope, now: number, o: IncomingPlace = {}): Promise<Received> {
  const f = peekFrame(env);
  if (f.kind !== FRAME.content) throw new PeopleCryptoError("malformed", `envelope ${env.id}: not a message`);
  const keys = ownKeys(db, from.deviceId, f.spk, f.opk);
  if (!keys) {
    if (message(db, from.deviceId, false, env.id)) return "known"; // the very same envelope again: its key is gone
    oweHello(db, from.deviceId, now); // they may use keys from before a restored backup
    return "no-key";
  }
  return storeIncoming(db, from.deviceId, { id: env.id, opk: f.opk, content: await openContent(me, from, env, keys) }, now, o);
}

/** Moves own messages forward (never back). Ids that are not here are ignored. */
export function applyReceipts(db: Database, device: string, items: readonly ReceiptItem[]): void {
  db.transaction(() => {
    for (const { id, s } of items) {
      const m = message(db, device, true, id);
      if (!m) continue;
      db.query("DELETE FROM out WHERE device = ? AND id = ? AND kind = 'msg'").run(device, id);
      if (!m.gone && m.state && RANK[s] > RANK[m.state]) db.query("UPDATE messages SET state = ? WHERE seq = ?").run(s, m.seq);
    }
  }).immediate();
}

/** The owner saw everything up to `upTo`. With read receipts off, the other side is never told, also not after they are turned on. */
export function markRead(db: Database, device: string, upTo: number, now: number): number {
  db.query("UPDATE messages SET read_at = ?, quiet = ? WHERE device = ? AND mine = 0 AND read_at IS NULL AND seq <= ?").run(now, getSettings(db).receipts ? 0 : 1, device, upTo);
  return unreadOf(db, device);
}
const unreadOf = (db: Database, device: string): number => count(db, "SELECT COUNT(*) AS n FROM messages WHERE device = ? AND gone = 0 AND mine = 0 AND read_at IS NULL", device);

// ---------------------------------------------------------------- what the page shows

/** What the linked contacts (peers.db) say about one device. */
export interface ChatContact { device: string; name: string; link: ChatLink; online: boolean; lastSeen: number | null }

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim().slice(0, PREVIEW_CHARS);
const fileOf = (db: Database, m: MessageRow): FileRow | null => (m.file ? fileRow(db, m.file) : null);
const kindOf = (m: MessageRow): MessageView["kind"] => (m.gone ? "deleted" : m.kind);
/** Read receipts work both ways: with ours off, theirs is not shown either. */
const stateOf = (m: MessageRow, receipts: boolean): SendState | null => (!m.mine || m.gone ? null : m.state === "read" && !receipts ? "delivered" : m.state);

function readyOf(db: Database, c: ChatContact): ChatReady {
  const h = helloRow(db, c.device);
  if (h?.clock) return "clock";
  if (h && h.caps !== null) return "ready";
  return h?.waiting_since && c.lastSeen !== null && c.lastSeen - h.waiting_since >= OLD_AFTER_MS ? "old" : "waiting";
}

export function chatSummary(db: Database, c: ChatContact): ChatSummary {
  const row = db.query("SELECT nickname, muted, keep FROM chats WHERE device = ?").get(c.device) as { nickname: string | null; muted: number; keep: ChatSummary["keep"] } | null;
  const m = db.query("SELECT * FROM messages WHERE device = ? AND gone < 2 ORDER BY seq DESC LIMIT 1").get(c.device) as MessageRow | null;
  const caps = helloRow(db, c.device)?.caps;
  return {
    ...c, nickname: row?.nickname ?? null, ready: readyOf(db, c), caps: caps ? (JSON.parse(caps) as Cap[]) : [], muted: row?.muted === 1, keep: row?.keep ?? 0, unread: unreadOf(db, c.device),
    last: m && { seq: m.seq, at: m.at, mine: m.mine === 1, kind: kindOf(m), text: oneLine(m.text), fileName: fileOf(db, m)?.name ?? null, state: stateOf(m, getSettings(db).receipts) },
  };
}

/** Keeps a contact's device name with its chat, so the chat still has a name after they are unlinked. */
export const noteName = (db: Database, device: string, name: string): void =>
  void db.query("INSERT INTO chats (device, name) VALUES (?1, ?2) ON CONFLICT(device) DO UPDATE SET name = ?2 WHERE name IS NOT ?2").run(device, cleanDeviceName(name));

/** Every device with messages here, also one that is not linked any more, with the name last noted. */
export const chatDevices = (db: Database): { device: string; name: string | null }[] =>
  db.query("SELECT DISTINCT m.device, c.name FROM messages m LEFT JOIN chats c ON c.device = m.device WHERE m.gone < 2").all() as { device: string; name: string | null }[];

/** Chats, newest message first, then contacts without one. Pass an `unlinked` contact for each of `chatDevices` that peers.db lacks. */
export function chatList(db: Database, contacts: readonly ChatContact[]): ChatListAnswer {
  const newest = new Map((db.query("SELECT device, MAX(seq) AS seq FROM messages WHERE gone < 2 GROUP BY device").all() as { device: string; seq: number }[]).map((r) => [r.device, r.seq]));
  const chats = contacts.map((c) => chatSummary(db, c)).sort((a, b) => (newest.get(b.device) ?? 0) - (newest.get(a.device) ?? 0) || (a.nickname ?? a.name).localeCompare(b.nickname ?? b.name));
  return { chats, unread: chats.reduce((n, c) => n + (c.muted ? 0 : c.unread), 0), settings: getSettings(db) };
}

function quoteOf(db: Database, device: string, id: string): QuoteView {
  const m = message(db, device, true, id) ?? message(db, device, false, id);
  return { id, mine: m?.mine === 1, text: m ? oneLine(m.text) : "", fileName: m ? (fileOf(db, m)?.name ?? null) : null, gone: !m || m.gone > 0 };
}

/** `pauseOf`: why a moving file stands still, known by the sender loop. */
export function messageView(db: Database, m: MessageRow, receipts: boolean, pauseOf: (fileId: string) => FilePause | null = () => null): MessageView {
  const f = fileOf(db, m);
  return { id: m.id, mine: m.mine === 1, seq: m.seq, at: m.at, ...(m.late ? { late: true } : {}), kind: kindOf(m), text: m.text, quote: m.re ? quoteOf(db, m.device, m.re) : null, file: f && fileView(f, pauseOf(f.id)), state: stateOf(m, receipts) };
}

/** One own message as the page shows it, for the answer of a send. */
export function sentView(db: Database, device: string, id: string): MessageView {
  const m = message(db, device, true, id);
  if (!m) throw noMessage();
  return messageView(db, m, getSettings(db).receipts);
}

/** One page of a chat, oldest first: the newest messages, or those before the seq `before`. */
export function chatPage(db: Database, device: string, o: { before?: number; limit?: number } = {}, pauseOf?: (fileId: string) => FilePause | null): Omit<ChatAnswer, "chat"> {
  const limit = Math.min(Math.max(Math.trunc(o.limit ?? PAGE_DEFAULT) || 1, 1), PAGE_MAX);
  const rows = db.query("SELECT * FROM messages WHERE device = ? AND gone < 2 AND seq < ? ORDER BY seq DESC LIMIT ?").all(device, o.before ?? Number.MAX_SAFE_INTEGER, limit + 1) as MessageRow[];
  const { receipts } = getSettings(db);
  const first = db.query("SELECT MIN(seq) AS seq FROM messages WHERE device = ? AND gone = 0 AND mine = 0 AND read_at IS NULL").get(device) as { seq: number | null };
  return { messages: rows.slice(0, limit).reverse().map((m) => messageView(db, m, receipts, pauseOf)), more: rows.length > limit, firstUnread: first.seq };
}

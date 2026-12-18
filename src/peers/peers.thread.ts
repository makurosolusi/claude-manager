import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { base32 } from "./peers.crypto.ts";
import { AUTO_TURN_LIMIT, HUMAN_TAIL, isThreadId, MEMBERS_MAX, NEW_THREADS_PER_HOUR, RATE_WINDOW_MS, REMOTE_TURNS_PER_HOUR, TEXT_MAX, TITLE_MAX, type ChatMsg, type Sender } from "./peers.chat.types.ts";
import { cacheDirectory, deviceOfHandle, parseDirectory } from "./peers.directory.ts";
import { getContact } from "./peers.contacts.ts";
import { recordMessage } from "./peers.db.ts";
import { mayReachAny } from "./peers.perms.ts";
import type { Identity } from "./peers.types.ts";

// Threads between two or more managers and the humans who join them. One path for every message, local or remote: it is stored,
// routed once on this device (thread, loop guard, work for the host), and only then sent on to the other devices.

export interface Thread { id: string; title: string; autoTurns: number; needsOwnerAt: number | null; members: string[] }
interface ThreadRow { id: string; title: string | null; auto_turns: number; needs_owner_at: number | null }

export const newId = (): string => base32(crypto.getRandomValues(new Uint8Array(10)));
const line = (s: unknown, max: number): string => String(s ?? "").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, " ").trim().slice(0, max);
export const isHuman = (handle: string): boolean => handle.endsWith(`/${HUMAN_TAIL}`);

export function getThread(db: Database, id: string): Thread | null {
  const t = db.query("SELECT id, title, auto_turns, needs_owner_at FROM threads WHERE id = ?").get(id) as ThreadRow | null;
  if (!t) return null;
  const members = (db.query("SELECT handle FROM members WHERE thread_id = ? ORDER BY rowid").all(id) as { handle: string }[]).map((r) => r.handle);
  return { id: t.id, title: t.title ?? "", autoTurns: t.auto_turns, needsOwnerAt: t.needs_owner_at, members };
}

export const listThreads = (db: Database): Thread[] =>
  (db.query("SELECT id FROM threads ORDER BY created_at DESC, rowid DESC").all() as { id: string }[]).map((r) => getThread(db, r.id)!);

function upsertThread(db: Database, id: string, title: string, members: readonly string[], now: number): void {
  db.query("INSERT OR IGNORE INTO threads (id, title, created_at) VALUES (?, ?, ?)").run(id, title || null, now);
  for (const h of members) db.query("INSERT OR IGNORE INTO members (thread_id, handle) VALUES (?, ?)").run(id, h);
}

/** Starts a thread here: the opener plus `others`. Nothing is sent until the first message. */
export function openThread(db: Database, opener: string, others: readonly string[], title: string, now = Date.now()): Thread {
  const members = [...new Set([opener, ...others])];
  if (members.length < 2) throw new CliError("a thread needs at least one other manager", 1, "invalid");
  if (members.length > MEMBERS_MAX) throw new CliError(`a thread holds at most ${MEMBERS_MAX} members`, 1, "invalid");
  const id = newId();
  upsertThread(db, id, line(title, TITLE_MAX), members, now);
  return getThread(db, id)!;
}

/** Handle of a manager or person: "<device id>/<name>", one clean line. */
const HANDLE_RE = /^[0-9A-HJKMNP-TV-Z]{16}\/[^\x00-\x1f\x7f-\x9f]{1,80}$/;
const ASKS_PER_HOUR = 60;

/** True and counted while `key` has fewer than `max` events in the last hour; false (not counted) once it is used up. */
function allow(db: Database, key: string, max: number, now: number): boolean {
  db.query("DELETE FROM rate WHERE key = ? AND at <= ?").run(key, now - RATE_WINDOW_MS);
  const n = (db.query("SELECT COUNT(*) AS n FROM rate WHERE key = ?").get(key) as { n: number }).n;
  if (n >= max) return false;
  db.query("INSERT INTO rate (key, at) VALUES (?, ?)").run(key, now);
  return true;
}

/**
 * Checks and applies one message on this device: sender really is on `fromDevice`, thread and members, the loop guard, and
 * the work for the host (wake rows for local members, answers for calls and directory requests). False means it was refused.
 */
export function routeMessage(db: Database, me: string, fromDevice: string, msg: ChatMsg, now = Date.now()): boolean {
  const from = msg.from;
  if (msg.v !== 1 || !isThreadId(msg.id) || !from || typeof from.handle !== "string" || !HANDLE_RE.test(from.handle) || deviceOfHandle(from.handle) !== fromDevice) return false;
  const remote = fromDevice !== me;
  if (msg.k === "card") return true; // an answer to a call: stored for the caller who waits for it
  if (msg.k === "dir") {
    const dir = remote ? parseDirectory(msg.data, fromDevice) : null;
    if (dir) cacheDirectory(db, fromDevice, dir);
    return true;
  }
  if (msg.k === "call" || msg.k === "dir?") {
    if (remote && !allow(db, `ask:${fromDevice}`, ASKS_PER_HOUR, now)) return false;
    db.query("INSERT INTO work (kind, from_device, msg_id, target, at) VALUES (?, ?, ?, ?, ?)").run(msg.k === "call" ? "call" : "dir", fromDevice, msg.id, typeof msg.to === "string" ? msg.to : null, now);
    return true;
  }
  if (msg.k !== "msg" || !isThreadId(msg.thread) || !Array.isArray(msg.members) || !msg.members.includes(from.handle) || msg.members.length > MEMBERS_MAX) return false;
  const members = msg.members.filter((h): h is string => typeof h === "string" && HANDLE_RE.test(h));
  // "Human" is only believed for a person posting on this very device: a remote device's claim is just a manager's message.
  const human = from.human === true && !remote;
  const known = getThread(db, msg.thread);
  if (known && !known.members.includes(from.handle) && !human) return false; // a stranger cannot write into someone's thread
  // Per sender (each local manager too) and, for another device, per device as well so changing handles gains nothing.
  if (!known && !human && (!allow(db, `thread:${from.handle}`, NEW_THREADS_PER_HOUR, now) || (remote && !allow(db, `thread:${fromDevice}`, NEW_THREADS_PER_HOUR, now)))) return false; // a new thread id is not a fresh 20-turn budget
  upsertThread(db, msg.thread, line(msg.title, TITLE_MAX), known && !known.members.includes(from.handle) ? [from.handle] : members, now);
  const t = getThread(db, msg.thread)!;
  let wake = true;
  if (human) {
    db.query("UPDATE threads SET auto_turns = 0, needs_owner_at = NULL WHERE id = ?").run(t.id);
    db.query("DELETE FROM rate WHERE key LIKE 'turn:%'").run(); // the owner stepped in: every device's hourly turn budget starts again
  } else if (t.autoTurns >= AUTO_TURN_LIMIT || (remote && !allow(db, `turn:${fromDevice}`, REMOTE_TURNS_PER_HOUR, now))) {
    db.query("UPDATE threads SET needs_owner_at = ? WHERE id = ?").run(now, t.id);
    wake = false;
  } else db.query("UPDATE threads SET auto_turns = auto_turns + 1 WHERE id = ?").run(t.id);
  // A device that may call no manager here (a friend by default) only chats: its message is kept, no manager is woken for it.
  // Which project it may reach is checked again when waking (peers.wake.ts), where the manager's project is known.
  if (wake && (!remote || mayReachAny(getContact(db, fromDevice), "call"))) {
    for (const h of t.members) {
      if (deviceOfHandle(h) === me && h !== from.handle && !isHuman(h)) db.query("INSERT INTO work (kind, from_device, msg_id, target, thread_id, at) VALUES ('wake', ?, ?, ?, ?, ?)").run(fromDevice, msg.id, h, t.id, now);
    }
  }
  return true;
}

/** Stores `msg` (sent by this device) and routes it here. False when it was refused. */
export function recordLocal(db: Database, me: string, msg: ChatMsg, now = Date.now()): boolean {
  if (!recordMessage(db, { id: msg.id, thread: msg.thread, from: me, body: JSON.stringify(msg), at: now })) return false;
  return routeMessage(db, me, me, msg, now);
}

/** Builds a thread message after the checks every writer needs: membership, text size, and (for a manager) the loop guard. */
export function composeMessage(db: Database, threadId: string, from: Sender, text: string): ChatMsg {
  const t = isThreadId(threadId) ? getThread(db, threadId) : null;
  if (!t) throw new CliError("no such thread (a thread id is 16 letters and digits; see `peers read`)", 1, "not_found");
  const body = text.replace(/\r\n/g, "\n").trim();
  if (!body) throw new CliError("the message is empty", 1, "invalid");
  if (body.length > TEXT_MAX) throw new CliError(`a message holds at most ${TEXT_MAX} characters`, 1, "invalid");
  if (!from.human && !t.members.includes(from.handle)) throw new CliError(`you are not in thread ${threadId}`, 1, "conflict");
  if (!from.human && t.autoTurns >= AUTO_TURN_LIMIT) {
    throw new CliError(`thread ${threadId} paused after ${AUTO_TURN_LIMIT} automatic turns: it waits for a person to post (the owner can run \`peers post ${threadId} --text ...\`)`, 1, "conflict");
  }
  const members = from.human && !t.members.includes(from.handle) ? [...t.members, from.handle] : t.members;
  return { v: 1, k: "msg", id: newId(), thread: threadId, members, from, text: body, ...(t.title ? { title: t.title } : {}) };
}

export interface ThreadMessage { id: string; device: string; from: Sender; text: string; at: number; read: boolean; mine: boolean }

/** The messages of a thread, oldest first. `markRead` also marks the ones that arrived from others as read. */
export function readThread(db: Database, id: string, me: string, markRead = true): ThreadMessage[] {
  const rows = db.query("SELECT id, from_device, body, at, read_at FROM messages WHERE thread_id = ? ORDER BY at, rowid").all(id) as { id: string; from_device: string; body: string; at: number; read_at: number | null }[];
  const out: ThreadMessage[] = [];
  for (const r of rows) {
    let m: ChatMsg;
    try {
      m = JSON.parse(r.body) as ChatMsg;
    } catch {
      continue; // not a chat message we wrote or accepted: nothing to show
    }
    if (m.k !== "msg") continue;
    out.push({ id: r.id, device: r.from_device, from: m.from, text: line(m.text, TEXT_MAX), at: r.at, read: r.read_at !== null || r.from_device === me, mine: r.from_device === me });
  }
  if (markRead) db.query("UPDATE messages SET read_at = ? WHERE thread_id = ? AND read_at IS NULL").run(Date.now(), id);
  return out;
}

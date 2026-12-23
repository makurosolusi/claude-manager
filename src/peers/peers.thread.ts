import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { base32 } from "./peers.crypto.ts";
import { AUTO_TURN_LIMIT, HUMAN_TAIL, isAuto, isTalk, isThreadId, LOCAL_THREADS_PER_HOUR, MEMBERS_MAX, NEW_THREADS_PER_HOUR, OPEN_WORK_MAX, RATE_WINDOW_MS, RELAY_MESSAGE_MAX, REVIEW_RATE_PER_HOUR, sealedSize, TEXT_MAX, TITLE_MAX, type ChatMsg, type Sender } from "./peers.chat.types.ts";
import { cacheDirectory, deviceOfHandle, noteHeard, parseDirectory, senderLabel } from "./peers.directory.ts";
import { getContact } from "./peers.contacts.ts";
import { recordMessage } from "./peers.db.ts";
import { isRepeat, openWork, ownerLetsGo, personWrote } from "./peers.pace.ts";
import { mayReachAny } from "./peers.perms.ts";
import { admit, enqueue, getReview, messageSettings, setDesk, type DeskState, type ReviewState } from "./peers.review.ts";
import { stripInvisible } from "../nodes/nodes.text.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { assertMayTalk, isDirect, wakeTargets } from "./peers.settings.ts";
import { attachmentRef, type FileRef, type SendFile } from "./peers.files.ts";
import type { Identity } from "./peers.types.ts";

// Threads between two or more managers and the humans who join them. One path for every message, local or remote: it is stored,
// routed once on this device (thread, loop guard, work for the host), and only then sent on to the other devices.

export interface Thread { id: string; title: string; autoTurns: number; needsOwnerAt: number | null; members: string[] }
interface ThreadRow { id: string; title: string | null; auto_turns: number; needs_owner_at: number | null }

export const newId = (): string => base32(crypto.getRandomValues(new Uint8Array(10)));
/** Text as anyone here sees it, the owner on a card and a manager alike: no control characters, nothing invisible. */
const line = (s: unknown, max: number): string => stripInvisible(String(s ?? "").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, " ")).trim().slice(0, max);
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

/**
 * Why the owner is told of a message: "request" waits for a yes or no, "answer" follows what a manager or the owner wrote,
 * "unanswered" gets no automatic reply, "handled" was answered by the reply desk or needed no answer,
 * "read" was read by Central, which does not answer (#326).
 */
export type ArrivalKind = "request" | "answer" | "unanswered" | "handled" | "read";
/**
 * What a friend's message turned into, on arrival and again after the reply desk; notifications listen for it. State "direct" without
 * a `kind`: the desk has yet to say.
 * `from` is this device's label for the sender (senderLabel), `to` the target's handle tail, `text` the friend's own words, and
 * `muted` is true while the owner muted the contact or the thread.
 */
export interface ReviewArrival { fromDevice: string; msgId: string; threadId: string; target: string; state: ReviewState; from: string; to: string; text: string; muted: boolean; kind?: ArrivalKind }
const arrivalListeners: ((e: ReviewArrival) => void)[] = [];
/** Calls `fn` for every friend's message on arrival, and again when the reply desk is done with it. A listener must not throw. Returns the way to stop listening. */
export function onReviewArrival(fn: (e: ReviewArrival) => void): () => void {
  arrivalListeners.push(fn);
  return () => { const i = arrivalListeners.indexOf(fn); if (i >= 0) arrivalListeners.splice(i, 1); };
}

/** Tells the listeners about a friend's message `msg` for `target`. */
export function announce(db: Database, me: string, fromDevice: string, msg: ChatMsg, target: string, state: ReviewState, kind?: ArrivalKind, now = Date.now()): void {
  if (!arrivalListeners.length) return;
  const muted = !!db.query("SELECT 1 FROM contacts WHERE device_id = ?1 AND muted_until > ?3 UNION ALL SELECT 1 FROM threads WHERE id = ?2 AND muted_until > ?3").get(fromDevice, msg.thread, now);
  const arrival: ReviewArrival = { fromDevice, msgId: msg.id, threadId: msg.thread, target, state, from: senderLabel(db, me, fromDevice, msg.from.handle, false),
    to: target.slice(target.indexOf("/") + 1), text: typeof msg.text === "string" ? stripInvisible(msg.text) : "", muted, ...(kind ? { kind } : {}) };
  if (untold) untold.push(arrival);
  else tell(arrival);
}
const tell = (a: ReviewArrival): void => { for (const fn of [...arrivalListeners]) fn(a); };
/** Set while a message is being stored (takeIn): what there is to tell then waits until that is done. */
let untold: ReviewArrival[] | null = null;

/** Queues one job (a manager's wake, or a reply by the desk) for `target`; false when that message already has one for it (a second deliver or a replay adds nothing). */
export const insertWork = (db: Database, kind: "wake" | "desk" | "talk", fromDevice: string, msgId: string, target: string, threadId: string, now: number): boolean =>
  db.query(`INSERT INTO work (kind, from_device, msg_id, target, thread_id, at) SELECT ?6, ?1, ?2, ?3, ?4, ?5
    WHERE NOT EXISTS (SELECT 1 FROM work WHERE kind = ?6 AND from_device = ?1 AND msg_id = ?2 AND target = ?3)`).run(fromDevice, msgId, target, threadId, now, kind).changes === 1;

/** True when a friend's device wrote the thread's first message: it chose the title and who is in it. */
export function friendStarted(db: Database, me: string, threadId: string): boolean {
  const first = db.query("SELECT from_device FROM messages WHERE thread_id = ? ORDER BY rowid LIMIT 1").get(threadId) as { from_device: string } | null;
  return first !== null && first.from_device !== me && getContact(db, first.from_device)?.trust !== "mine";
}

/** True when the manager `handle` of this device wrote the thread's first message. */
export function openedBy(db: Database, me: string, threadId: string, handle: string): boolean {
  const first = db.query("SELECT from_device, body FROM messages WHERE thread_id = ? ORDER BY rowid LIMIT 1").get(threadId) as { from_device: string; body: string } | null;
  return first?.from_device === me && (JSON.parse(first.body) as Partial<ChatMsg>).from?.handle === handle;
}

/**
 * The members a friend's message may name. Of the owner's side only the one manager here it starts to write to, and this device's
 * person: others it lists (on this device or another of the owner's) would hear, and be woken by, what that manager answers.
 */
function friendsMembers(db: Database, me: string, known: Thread | null, members: readonly string[]): string[] {
  const own = (h: string) => deviceOfHandle(h) === me || getContact(db, deviceOfHandle(h))?.trust === "mine";
  const to = known ? undefined : members.find((h) => deviceOfHandle(h) === me && !isHuman(h));
  return members.filter((h) => !own(h) || h === to || (deviceOfHandle(h) === me && isHuman(h)));
}

/** True when the newest message from here in the thread is a manager's or the owner's, not the reply desk's: what a friend writes next answers it. */
function awaitsAnswer(db: Database, me: string, threadId: string): boolean {
  const row = db.query("SELECT body FROM messages WHERE thread_id = ? AND from_device = ? AND json_valid(body) AND json_extract(body, '$.k') = 'msg' ORDER BY rowid DESC LIMIT 1").get(threadId, me) as { body: string } | null;
  return row !== null && !isAuto(JSON.parse(row.body) as ChatMsg);
}

/**
 * Delivers a message the owner let through (forward: its target; redirect: the new handle): one wake for that manager, when it lives
 * here. The wake text then says the words came from outside and were let through. False when the item is not forwarded or redirected,
 * or its wake was already queued (calling it again wakes nobody twice).
 */
export function deliverReviewed(db: Database, me: string, fromDevice: string, msgId: string, now = Date.now()): boolean {
  const r = getReview(db, fromDevice, msgId);
  if (!r || (r.state !== "forwarded" && r.state !== "redirected")) return false;
  const to = r.state === "redirected" ? r.toHandle : r.target;
  if (!to || deviceOfHandle(to) !== me || isHuman(to)) return false;
  return insertWork(db, "wake", fromDevice, msgId, to, r.threadId, now);
}

/** Queues a message the owner passed on by hand, as a message and not as work, for its manager here. False when that manager lives elsewhere or it is queued already. */
export function deliverMessage(db: Database, me: string, fromDevice: string, msgId: string, now = Date.now()): boolean {
  const r = getReview(db, fromDevice, msgId);
  if (!r || deviceOfHandle(r.target) !== me || isHuman(r.target)) return false;
  return db.transaction(() => {
    // Whatever was still going to answer it is replaced: the manager itself does. One that got it before may get it again.
    db.query("UPDATE work SET done = 1 WHERE kind IN ('desk', 'reply', 'wake') AND done = 0 AND from_device = ? AND msg_id = ?").run(fromDevice, msgId);
    // One that waited only for a limit has nothing left to wait for.
    db.query("UPDATE review SET state = 'direct', held = NULL, decided_at = ?, decided_by = 'system' WHERE from_device = ? AND msg_id = ? AND state = 'waiting' AND ask IS NULL AND held = 'limit'").run(now, fromDevice, msgId);
    db.query("DELETE FROM work WHERE kind = 'talk' AND done = 1 AND from_device = ? AND msg_id = ?").run(fromDevice, msgId);
    return insertWork(db, "talk", fromDevice, msgId, r.target, r.threadId, now);
  }).immediate();
}

/** Handle of a manager or person: "<device id>/<name>", one clean line. */
const HANDLE_RE = /^[0-9A-HJKMNP-TV-Z]{16}\/[^\x00-\x1f\x7f-\x9f]{1,80}$/;
const ASKS_PER_HOUR = 60;

/** True and counted while `key` has fewer than `max` events in the last hour; false (not counted) once it is used up. */
export function allow(db: Database, key: string, max: number, now: number): boolean {
  db.query("DELETE FROM rate WHERE key = ? AND at <= ?").run(key, now - RATE_WINDOW_MS);
  const n = (db.query("SELECT COUNT(*) AS n FROM rate WHERE key = ?").get(key) as { n: number }).n;
  if (n >= max) return false;
  db.query("INSERT INTO rate (key, at) VALUES (?, ?)").run(key, now);
  return true;
}

/**
 * The one check of a message's shape: another device wrote it, so each field may be of any type. What follows may rely on the types of
 * ChatMsg, except that `members` may hold anything and `data` is only known to be an object or absent.
 */
function wellFormed(msg: ChatMsg): boolean {
  const text = (v: unknown) => v === undefined || typeof v === "string";
  const from = msg.from as Partial<Sender> | null | undefined;
  return msg.v === 1 && isThreadId(msg.id) && typeof from === "object" && from !== null && typeof from.handle === "string"
    && (msg.k === "msg" ? typeof msg.text === "string" : text(msg.text)) && text(msg.title) && (msg.data === undefined || typeof msg.data === "object");
}

/**
 * Stores a message another device sent and routes it, as one step: when anything fails, nothing of it is left and it can be tried again.
 * The listeners hear of it once it is stored. Of a "refused" one only the id is kept, so that it is known when it comes again: its words
 * are in no conversation, whichever it names. The id inside must be the envelope's (`m.id`): the work it makes finds the stored message
 * by that id. "known" when it was here already.
 */
export function takeIn(db: Database, me: string, m: { id: string; from: string; body: string; at: number }, msg: Record<string, unknown>): "taken" | "refused" | "known" {
  const told: ReviewArrival[] = [];
  let how: "taken" | "refused" | "known";
  untold = told;
  try {
    how = db.transaction(() => {
      if (!recordMessage(db, { ...m, thread: typeof msg.thread === "string" ? msg.thread : "" })) return "known";
      if (msg.id === m.id && routeMessage(db, me, m.from, msg as unknown as ChatMsg)) return "taken";
      db.query("UPDATE messages SET body = '{}', thread_id = '' WHERE from_device = ? AND id = ?").run(m.from, m.id);
      return "refused";
    }).immediate();
  } finally {
    untold = null;
  }
  told.forEach(tell);
  return how;
}

/**
 * Checks and applies one message on this device: sender really is on `fromDevice`, thread and members, the count of machine messages in a
 * row, and the work for the host (wake rows for local members, the desk's reply to a friend, answers for calls and directory requests).
 * False means it was refused. How many or how fast never refuses another device's message: its work waits (peers.pace.ts).
 */
export function routeMessage(db: Database, me: string, fromDevice: string, msg: ChatMsg, now = Date.now()): boolean {
  if (!wellFormed(msg)) return false;
  const from = msg.from;
  if (!HANDLE_RE.test(from.handle) || deviceOfHandle(from.handle) !== fromDevice) return false;
  const remote = fromDevice !== me;
  if (msg.k === "card") return true; // an answer to a call: stored for the caller who waits for it
  if (msg.k === "dir") {
    const dir = remote ? parseDirectory(msg.data, fromDevice) : null;
    if (dir) cacheDirectory(db, fromDevice, dir);
    // The contact holds the list now; the message row stays only to know a replay by its id.
    db.query("UPDATE messages SET body = '{\"k\":\"dir\"}' WHERE from_device = ? AND id = ?").run(fromDevice, msg.id);
    return true;
  }
  if (remote && msg.k !== "dir?") noteHeard(db, fromDevice, false, now);
  if (msg.k === "rcpt") return true; // stored for applyReceipts (peers.receipts.ts), which reads it
  if (msg.k === "call" || msg.k === "dir?") {
    if (remote && !allow(db, `ask:${fromDevice}`, ASKS_PER_HOUR, now)) return false;
    if (remote && msg.k === "dir?") noteHeard(db, fromDevice, true, now);
    db.query("INSERT INTO work (kind, from_device, msg_id, target, at) VALUES (?, ?, ?, ?, ?)").run(msg.k === "call" ? "call" : "dir", fromDevice, msg.id, typeof msg.to === "string" ? msg.to : null, now);
    return true;
  }
  if (msg.k !== "msg" || !isThreadId(msg.thread) || !Array.isArray(msg.members) || !msg.members.includes(from.handle) || msg.members.length > MEMBERS_MAX) return false;
  const members = msg.members.filter((h): h is string => typeof h === "string" && HANDLE_RE.test(h));
  // The owner is only a person posting on this very device. Another device can claim that a person wrote, and that starts the count of machine
  // messages again, nothing more: in every other way it is a manager's message.
  const human = from.human === true && !remote;
  const auto = isAuto(msg);
  const person = from.human === true && !auto;
  const known = getThread(db, msg.thread);
  // A stranger cannot write into someone's thread; another device already in it may bring its own other managers in (a redirect
  // needs this). A manager on this device must be a member itself.
  if (known && !known.members.includes(from.handle) && !human && !(remote && known.members.some((h) => deviceOfHandle(h) === fromDevice))) return false;
  // New conversations: per local manager, which is refused, and per other device, whatever handles it uses, whose message is kept for later.
  if (!known && !remote && !human && !allow(db, `thread:${from.handle}`, LOCAL_THREADS_PER_HOUR, now)) return false;
  const crowded = !known && remote && !allow(db, `thread:${fromDevice}`, NEW_THREADS_PER_HOUR, now);
  const contact = remote ? getContact(db, fromDevice) : null;
  const friend = remote && contact?.trust !== "mine";
  const named = friend ? friendsMembers(db, me, known, members) : members;
  upsertThread(db, msg.thread, line(msg.title, TITLE_MAX), known && !known.members.includes(from.handle) ? [from.handle] : named, now);
  const t = getThread(db, msg.thread)!;
  if (human) {
    db.query("UPDATE threads SET rejected_at = NULL WHERE id = ?").run(t.id);
    ownerLetsGo(db, t.id, now);
  } else if (person) personWrote(db, t.id);
  else db.query("UPDATE threads SET auto_turns = MIN(auto_turns + 1, ?1), needs_owner_at = CASE WHEN auto_turns + 1 >= ?1 THEN COALESCE(needs_owner_at, ?2) END WHERE id = ?3").run(AUTO_TURN_LIMIT, now, t.id);
  /** This message is the one that stopped the conversation: the owner is told once. */
  const stopped = !person && t.needsOwnerAt === null && t.autoTurns + 1 >= AUTO_TURN_LIMIT;
  const repeat = isRepeat(db, fromDevice, msg, now);
  const full = remote && openWork(db, fromDevice) >= OPEN_WORK_MAX;
  // The owner's switches (peers.settings.ts): a device or manager turned off is neither woken nor queued; the message stays in the thread.
  const locals = t.members.filter((h) => deviceOfHandle(h) === me && h !== from.handle && !isHuman(h));
  const targets = wakeTargets(db, contact, human, locals);
  if (friend) {
    // A friend's message wakes no manager (peers.review.ts): the reply desk answers it (peers.desk.ts), and only the owner's decision on it
    // queues a wake (deliverReviewed). Known here already: no automatic reply in a switched-off conversation, and none to what another desk
    // wrote, or two desks would loop, or to the same words again. The desk checks the rest. One review row per message (its key is sender
    // and id), so with several local members only the first is the target; redirect reaches others.
    const target = targets[0] ?? locals[0];
    if (target) {
      const over = !allow(db, `review:${fromDevice}`, contact?.perms?.ratePerHour ?? REVIEW_RATE_PER_HOUR, now) || crowded || full;
      const desk: DeskState | undefined = auto || repeat ? "quiet" : !targets.length ? "off" : undefined;
      const state = enqueue(db, { from: fromDevice, id: msg.id, thread: t.id, target, perms: contact?.perms ?? null, overLimit: over && !desk, desk }, now);
      if (state === "direct" && !desk) insertWork(db, "desk", fromDevice, msg.id, target, t.id, now);
      const open = !desk && !stopped;
      // Over a limit it goes in by itself later (peers.waiting.ts), and a repeat needs no answer: nothing for the owner to do. Nor does a
      // flood of messages that get no answer anyway ring for each one.
      announce(db, me, fromDevice, msg, target, state, state === "waiting" || (repeat && !auto) || (state === "direct" && over) ? "handled" : state !== "direct" || (open && isDirect(messageSettings(db), contact)) ? undefined : awaitsAnswer(db, me, t.id) ? "answer" : open ? undefined : "unanswered", now); // the manager itself hears an answer to what it asked
    }
  } else if (!auto && (remote || !isTalk(msg)) && (remote ? mayReachAny(contact, "call") : human || !friendStarted(db, me, t.id))) {
    // In a thread a friend started, a manager answers that friend only: the friend, not the owner, may have put the others in it.
    // Own devices skip review; their row only says how it went. Which project one may reach is checked again when waking (peers.wake.ts), where the project is known.
    if (remote && targets[0]) admit(db, { from: fromDevice, id: msg.id, thread: t.id, target: targets[0] }, now, full && !repeat);
    if (full && !repeat) return true; // it waits for room (peers.waiting.ts)
    if (!repeat) for (const h of targets) insertWork(db, "wake", fromDevice, msg.id, h, t.id, now);
    else if (remote) setDesk(db, fromDevice, msg.id, "quiet");
  }
  return true;
}

/** Stores `msg` (sent by this device) and routes it here. False when it was refused. */
export function recordLocal(db: Database, me: string, msg: ChatMsg, now = Date.now()): boolean {
  if (!recordMessage(db, { id: msg.id, thread: msg.thread, from: me, body: JSON.stringify(msg), at: now })) return false;
  return routeMessage(db, me, me, msg, now);
}

/** True when some member's device is not one of the owner's (`me` or a linked own device). */
const leavesOwner = (db: Database, me: string, members: readonly string[]): boolean =>
  members.map(deviceOfHandle).some((d) => d !== me && getContact(db, d)?.trust !== "mine");

/**
 * Builds a thread message after the checks every writer needs: membership, text size, and (for a manager) the loop guard. Secrets are
 * taken out of what a manager or the reply desk sends to a friend; the owner's own words go as written.
 */
export type Origin = "desk" | "message-turn";
export function composeMessage(db: Database, threadId: string, from: Sender, text: string, file?: SendFile, by?: Origin): ChatMsg {
  const auto = by === "desk", talk = by === "message-turn";
  const t = isThreadId(threadId) ? getThread(db, threadId) : null;
  if (!t) throw new CliError("no such thread (a thread id is 16 letters and digits; see `peers read`)", 1, "not_found");
  const clean = !from.human && leavesOwner(db, deviceOfHandle(from.handle), t.members) ? redactSecrets : (s: string) => s;
  const body = clean(text.replace(/\r\n/g, "\n").trim());
  if (!body && !file) throw new CliError("the message is empty", 1, "invalid");
  if (body.length > TEXT_MAX) throw new CliError(`a message holds at most ${TEXT_MAX} characters`, 1, "invalid");
  if (!from.human && !t.members.includes(from.handle)) throw new CliError(`you are not in thread ${threadId}`, 1, "conflict");
  if (!from.human && t.autoTurns >= AUTO_TURN_LIMIT) {
    throw new CliError(`thread ${threadId} paused after ${AUTO_TURN_LIMIT} automatic turns: it waits for a person to post (the owner can run \`peers post ${threadId} --text ...\`)`, 1, "conflict");
  }
  assertMayTalk(db, from, t.members);
  const members = from.human && !t.members.includes(from.handle) ? [...t.members, from.handle] : t.members;
  const msg: ChatMsg = { v: 1, k: "msg", id: newId(), thread: threadId, members, from, text: body, ...(t.title ? { title: clean(t.title) } : {}), ...(file || auto || talk ? { data: { ...(file ? { file } : {}), ...(auto ? { auto } : {}), ...(talk ? { talk } : {}) } } : {}) };
  // The relay refuses a bigger one for good ("too-large"): say so now instead of keeping a message that is never delivered.
  const size = sealedSize(JSON.stringify(msg));
  if (size > RELAY_MESSAGE_MAX) throw new CliError(`the message is too large to send: ${size} bytes once encrypted, the limit is ${RELAY_MESSAGE_MAX} (send a smaller file or a shorter text)`, 1, "invalid");
  return msg;
}

/** `file` is a checked attachment (peers.files.ts); only its reference, never its bytes, is handed on from a read. `auto`: a reply desk wrote it. */
export interface ThreadMessage { id: string; device: string; from: Sender; text: string; at: number; read: boolean; mine: boolean; file?: FileRef; auto?: boolean }

/** The reference of the file in a message, when it passes every check; null otherwise (the message is shown without it). */
export const fileOf = (m: Pick<ChatMsg, "data">): FileRef | null =>
  attachmentRef((m.data as { file?: unknown } | null | undefined)?.file);

/** One stored thread message's text (cleaned to TEXT_MAX) and file reference, by sender and id; null when its body is gone or not a message. */
export function storedMessage(db: Database, fromDevice: string, id: string): { text: string; file: FileRef | null } | null {
  const row = db.query("SELECT body FROM messages WHERE from_device = ? AND id = ?").get(fromDevice, id) as { body: string } | null;
  let m: ChatMsg;
  try {
    m = JSON.parse(row?.body ?? "null") as ChatMsg;
  } catch {
    return null; // a damaged body: nothing to show
  }
  return m?.k === "msg" ? { text: line(m.text, TEXT_MAX), file: fileOf(m) } : null;
}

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
    if (m.k !== "msg" || typeof (m.from as Partial<Sender> | null | undefined)?.handle !== "string") continue; // versions up to 3.31 also kept what they refused
    const file = fileOf(m);
    out.push({ id: r.id, device: r.from_device, from: m.from, text: line(m.text, TEXT_MAX), at: r.at, read: r.read_at !== null || r.from_device === me, mine: r.from_device === me, ...(file ? { file } : {}), ...(isAuto(m) ? { auto: true } : {}) });
  }
  if (markRead) db.query("UPDATE messages SET read_at = ? WHERE thread_id = ? AND read_at IS NULL").run(Date.now(), id);
  return out;
}

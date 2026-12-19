import type { Database } from "bun:sqlite";
import { getContact } from "./peers.contacts.ts";
import { getReview } from "./peers.review.ts";
import { readThread, type ThreadMessage } from "./peers.thread.ts";

// What a manager may read in a thread. Every message from a friend's device waits for the owner's review before it reaches a
// manager, and reading is reaching: a manager's read (the peer_read tool, `peers read`) shows such a message only once the owner
// let it through. The owner's own views (the web thread view, the Messages page, search) read the thread whole.

/** Meta key: the first moment review existed on this device (see reviewSince). */
export const REVIEW_SINCE_KEY = "review:since";

/**
 * When review began here. A friend's message older than this has no review row because review did not exist yet: it stays
 * visible, as before. The value is fixed once, at the earliest of the first review row, the first audit row and `now`; routing
 * fixes it with the first friend's message it sees (`now` = that message's arrival), so every message that arrived while review
 * existed is judged by its review row, and one with none (never queued, say its target was switched off) stays hidden.
 */
export function reviewSince(db: Database, now = Date.now()): number {
  const stored = db.query("SELECT value FROM meta WHERE key = ?").get(REVIEW_SINCE_KEY) as { value: string } | null;
  if (stored) return Number(stored.value);
  const first = db.query("SELECT MIN(at) AS at FROM (SELECT MIN(at) AS at FROM review UNION ALL SELECT MIN(at) FROM audit)").get() as { at: number | null };
  const since = Math.min(first.at ?? now, now);
  db.query("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(REVIEW_SINCE_KEY, String(since));
  return Number((db.query("SELECT value FROM meta WHERE key = ?").get(REVIEW_SINCE_KEY) as { value: string }).value);
}

/**
 * True when manager `viewer` (its handle; undefined when not known, as for the CLI) may read `m`. This device's own messages and
 * the owner's other devices' always; a friend's only when the owner forwarded it, or redirected it to this very viewer; and a
 * friend's from before review existed.
 */
export function managerMaySee(db: Database, me: string, m: Pick<ThreadMessage, "id" | "device" | "at">, viewer: string | undefined, since: number): boolean {
  if (m.device === me || getContact(db, m.device)?.trust === "mine") return true;
  const r = getReview(db, m.device, m.id);
  if (!r) return m.at < since;
  if (r.state === "forwarded") return true;
  return r.state === "redirected" && viewer !== undefined && r.toHandle === viewer;
}

export const TITLE_HELD = "(title held for owner review)";

/** A thread's title as manager `viewer` may see it: a friend chose it, so it shows only once some message of the thread is visible to that reader. */
export function managerTitle(db: Database, me: string, threadId: string, title: string, viewer: string | undefined): string {
  const since = reviewSince(db);
  return readThread(db, threadId, me, false).some((m) => managerMaySee(db, me, m, viewer, since)) ? title : TITLE_HELD;
}

export const heldLine =(n: number): string => `(${n} message${n === 1 ? "" : "s"} waiting for owner review)`;

/**
 * A thread as a manager may read it: the visible messages (only those are marked read) and how many hidden ones still wait for
 * the owner. One already decided against (rejected, expired, rate-limited, redirected to another manager) is neither shown nor counted.
 */
export function readThreadAsManager(db: Database, id: string, me: string, viewer?: string): { messages: ThreadMessage[]; held: number } {
  const since = reviewSince(db);
  const all = readThread(db, id, me, false);
  const messages = all.filter((m) => managerMaySee(db, me, m, viewer, since));
  const mark = db.query("UPDATE messages SET read_at = ? WHERE from_device = ? AND id = ? AND read_at IS NULL");
  const now = Date.now();
  for (const m of messages) if (!m.read) mark.run(now, m.device, m.id);
  const waiting = (m: ThreadMessage) => { const state = getReview(db, m.device, m.id)?.state; return state === undefined || state === "waiting"; };
  return { messages, held: all.filter((m) => !messages.includes(m) && waiting(m)).length };
}

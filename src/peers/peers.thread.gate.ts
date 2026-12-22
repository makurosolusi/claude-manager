import type { Database } from "bun:sqlite";
import { getContact } from "./peers.contacts.ts";
import { getReview, ownerSentTo } from "./peers.review.ts";
import { readThread, type ThreadMessage } from "./peers.thread.ts";

// What a manager may read in a thread. A friend's message reaches a manager only by the owner's decision on it, and reading is
// reaching: a manager's read (the peer_read tool, `peers read`) shows such a message only once the owner let it through. What a reply
// desk wrote stays hidden too: the friend it answered could steer those words. The owner's own views (the web thread view, the Messages page, search) read the thread whole.

/**
 * True when manager `viewer` (its handle; undefined when not known, as for the CLI) may read `m`. This device's own messages and
 * the owner's other devices' always, except what a reply desk wrote; a friend's only when the owner forwarded it, or redirected it to this very viewer. A message a
 * rule forwarded, or one from before review existed, has no owner's decision and is hidden: nothing stored shows that a manager saw it
 * (`read_at` is also set by the owner's own view).
 */
export function managerMaySee(db: Database, me: string, m: Pick<ThreadMessage, "id" | "device" | "auto">, viewer: string | undefined): boolean {
  if (m.device === me || getContact(db, m.device)?.trust === "mine") return m.auto !== true;
  const r = getReview(db, m.device, m.id);
  const to = ownerSentTo(r);
  return to !== null && (r?.state === "forwarded" || to === viewer);
}

export const TITLE_HELD = "(a friend's device chose the title: not shown)";

/**
 * A thread's title as a manager may see it. The device of the thread's first message chose it: a friend's is never shown, because the
 * owner's yes covers a message, not the title that came along with it.
 */
export function managerTitle(db: Database, me: string, threadId: string, title: string, _viewer?: string): string {
  const first = db.query("SELECT from_device FROM messages WHERE thread_id = ? ORDER BY rowid LIMIT 1").get(threadId) as { from_device: string } | null;
  return !title || !first || first.from_device === me || getContact(db, first.from_device)?.trust === "mine" ? title : TITLE_HELD;
}

export const heldLine =(n: number): string => `(${n} message${n === 1 ? "" : "s"} waiting for owner review)`;

/**
 * A thread as a manager may read it: the visible messages (only those are marked read) and how many hidden ones still wait for
 * the owner's yes or no. Any other (left to the reply desk, rejected, expired, rate-limited, redirected to another manager, forwarded by an
 * old rule, or from before review existed, which nobody can decide on) is neither shown nor counted.
 */
export function readThreadAsManager(db: Database, id: string, me: string, viewer?: string): { messages: ThreadMessage[]; held: number } {
  const all = readThread(db, id, me, false);
  const messages = all.filter((m) => managerMaySee(db, me, m, viewer));
  const mark = db.query("UPDATE messages SET read_at = ? WHERE from_device = ? AND id = ? AND read_at IS NULL");
  const now = Date.now();
  for (const m of messages) if (!m.read) mark.run(now, m.device, m.id);
  return { messages, held: all.filter((m) => getReview(db, m.device, m.id)?.state === "waiting").length };
}

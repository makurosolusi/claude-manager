import type { Database } from "bun:sqlite";
import { getContact } from "./peers.contacts.ts";
import { getReview, ownerSentTo } from "./peers.review.ts";
import { readThread, type ThreadMessage } from "./peers.thread.ts";

// What a manager may read in a thread. Every message from a friend's device waits for the owner's review before it reaches a
// manager, and reading is reaching: a manager's read (the peer_read tool, `peers read`) shows such a message only once the owner
// let it through. The owner's own views (the web thread view, the Messages page, search) read the thread whole.

/**
 * True when manager `viewer` (its handle; undefined when not known, as for the CLI) may read `m`. This device's own messages and
 * the owner's other devices' always; a friend's only when the owner forwarded it, or redirected it to this very viewer. A message a
 * rule forwarded, or one from before review existed, has no owner's decision and is hidden: nothing stored shows that a manager saw it
 * (`read_at` is also set by the owner's own view).
 */
export function managerMaySee(db: Database, me: string, m: Pick<ThreadMessage, "id" | "device">, viewer: string | undefined): boolean {
  if (m.device === me || getContact(db, m.device)?.trust === "mine") return true;
  const r = getReview(db, m.device, m.id);
  const to = ownerSentTo(r);
  return to !== null && (r?.state === "forwarded" || to === viewer);
}

export const TITLE_HELD = "(title held for owner review)";

/** A thread's title as manager `viewer` may see it: a friend chose it, so it shows only once some message of the thread is visible to that reader. */
export function managerTitle(db: Database, me: string, threadId: string, title: string, viewer: string | undefined): string {
  return readThread(db, threadId, me, false).some((m) => managerMaySee(db, me, m, viewer)) ? title : TITLE_HELD;
}

export const heldLine =(n: number): string => `(${n} message${n === 1 ? "" : "s"} waiting for owner review)`;

/**
 * A thread as a manager may read it: the visible messages (only those are marked read) and how many hidden ones still wait for
 * the owner. One no longer up for review (rejected, expired, rate-limited, redirected to another manager, forwarded by an old rule) is
 * neither shown nor counted.
 */
export function readThreadAsManager(db: Database, id: string, me: string, viewer?: string): { messages: ThreadMessage[]; held: number } {
  const all = readThread(db, id, me, false);
  const messages = all.filter((m) => managerMaySee(db, me, m, viewer));
  const mark = db.query("UPDATE messages SET read_at = ? WHERE from_device = ? AND id = ? AND read_at IS NULL");
  const now = Date.now();
  for (const m of messages) if (!m.read) mark.run(now, m.device, m.id);
  const waiting = (m: ThreadMessage) => { const state = getReview(db, m.device, m.id)?.state; return state === undefined || state === "waiting"; };
  return { messages, held: all.filter((m) => !messages.includes(m) && waiting(m)).length };
}

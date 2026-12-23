import type { Database } from "bun:sqlite";
import { managerSender } from "./peers.chat.ts";
import { AUTO_TURN_LIMIT, isAuto, type ChatCtx, type ChatMsg, type LocalManager } from "./peers.chat.types.ts";
import { getContact, type Contact } from "./peers.contacts.ts";
import { deviceOfHandle, managerHandle } from "./peers.directory.ts";
import { mayReach } from "./peers.perms.ts";
import { getReview, messageSettings, setDesk, type DeskState, type HeldWhy } from "./peers.review.ts";
import { talkRefusal } from "./peers.settings.ts";
import { announce, friendStarted, getThread, type ArrivalKind } from "./peers.thread.ts";
import type { Identity } from "./peers.types.ts";

// What the two ways to answer another device's message share: the manager itself (peers.direct.ts) and the reply desk (peers.desk.ts).

export interface Job { seq: number; kind: string; from_device: string; msg_id: string; target: string; thread_id: string }
export const openJobs = (db: Database, kinds: readonly string[]): Job[] =>
  db.query(`SELECT seq, kind, from_device, msg_id, target, thread_id FROM work WHERE done = 0 AND kind IN (${kinds.map(() => "?").join(",")}) ORDER BY seq`).all(...kinds) as Job[];

export const bodyOf = (db: Database, device: string, id: string): ChatMsg | null => {
  const row = db.query("SELECT body FROM messages WHERE from_device = ? AND id = ? AND json_valid(body)").get(device, id) as { body: string } | null;
  const m = row ? (JSON.parse(row.body) as ChatMsg) : null;
  return m?.k === "msg" ? m : null;
};

export type Gate = { ok: true; contact: Contact; manager: LocalManager; hidden: boolean } | { ok: false; why: string; silent?: boolean; /** Until the owner resumes it: the stop-all switch, or a paused budget. */ hold?: boolean; /** The message waits for the owner (the caller puts it in review state "waiting"), not a desk answer. */ owner?: boolean; held?: HeldWhy };

/**
 * Before this message arrived, `target` itself wrote in the conversation; in one the friend started, that or the owner's Send to it on
 * a message there, not a reply the owner wrote himself ("who is this?"); in any other one also the owner's own words. A reply desk's
 * words never count.
 */
function opened(db: Database, me: string, j: Job): boolean {
  const theirs = friendStarted(db, me, j.thread_id);
  const at = getReview(db, j.from_device, j.msg_id)?.at ?? 0;
  if (theirs && db.query("SELECT 1 FROM audit WHERE thread = ? AND actor = 'owner' AND action = 'message' AND at <= ?").get(j.thread_id, at)) return true;
  const rows = db.query("SELECT id FROM messages WHERE thread_id = ? AND from_device = ? AND rowid < (SELECT rowid FROM messages WHERE from_device = ? AND id = ?)").all(j.thread_id, me, j.from_device, j.msg_id) as { id: string }[];
  return rows.some((r) => { const m = bodyOf(db, me, r.id); return m !== null && !isAuto(m) && ((m.from.human === true && !theirs) || m.from.handle === j.target); });
}

/**
 * Whether an answer to this message may go out now, written `by` the manager itself or the reply desk. Asked before a run and again
 * before the desk's reply is sent. `silent`: a blocked or gone device. A message the owner passed on by hand (kind "talk") needs no
 * call grant and no switch, as with Forward.
 */
export function gate(ctx: ChatCtx, db: Database, me: Identity, j: Job, by: "manager" | "desk"): Gate {
  const contact = getContact(db, j.from_device);
  const thread = getThread(db, j.thread_id);
  if (!contact || contact.blocked || contact.state !== "active" || !thread) return { ok: false, why: "the device is blocked or no longer linked", silent: true };
  const manager = (ctx.managers?.() ?? []).find((m) => managerHandle(me.deviceId, m.label) === j.target);
  if (!manager) return { ok: false, why: "the manager is gone" };
  const no = (why: string): Gate => ({ ok: false, why });
  // An answer goes to every member device, so in a friend's conversation a third one (a friend's friend, or the owner's other computer) would get it too.
  if (contact.trust !== "mine" && !thread.members.every((h) => [me.deviceId, j.from_device].includes(deviceOfHandle(h)))) return no("another device is in the conversation");
  // A friend can't start a conversation with Central (T-954), only write on in one that is open (`opened`); nobody replies in its name.
  if (manager.central && contact.trust !== "mine" && j.kind !== "talk") {
    if (by === "desk") return { ok: false, why: "no automatic reply goes out for Central; it waits for the owner in Inbox", owner: true };
    if (!opened(db, me.deviceId, j)) return { ok: false, why: "a conversation a friend started with Central waits for the owner in Inbox", owner: true, held: "first" };
  }
  const talk = talkRefusal(db, managerSender(me, manager), thread.members);
  if (talk) return { ok: false, why: talk, hold: messageSettings(db).stopAll };
  const hidden = me.hiddenProjects.includes(manager.project);
  const reach = j.kind === "talk" ? !contact.perms?.deny?.includes(manager.project) : mayReach(contact, manager.project, "call");
  if (hidden || !reach) return no("this device may not message that project's managers");
  if (ctx.paused?.(manager.id)) return { ok: false, why: "the manager is paused by its budget", hold: true };
  if (thread.autoTurns >= AUTO_TURN_LIMIT) {
    db.query("UPDATE threads SET needs_owner_at = COALESCE(needs_owner_at, ?) WHERE id = ?").run(Date.now(), thread.id);
    return no(`paused after ${AUTO_TURN_LIMIT} automatic turns`);
  }
  return { ok: true, contact, manager, hidden };
}

/** Stores how it ended for these messages, and tells the owner's notices when `kind` is given. A message that became a request says so. */
export function finish(db: Database, me: string, jobs: readonly Pick<Job, "from_device" | "msg_id">[], desk: DeskState, kind?: ArrivalKind): void {
  for (const j of jobs) {
    setDesk(db, j.from_device, j.msg_id, desk);
    const msg = kind ? bodyOf(db, j.from_device, j.msg_id) : null;
    const row = msg ? getReview(db, j.from_device, j.msg_id) : null;
    if (msg && row) announce(db, me, j.from_device, msg, row.target, row.state, row.state === "waiting" ? "request" : kind);
  }
}

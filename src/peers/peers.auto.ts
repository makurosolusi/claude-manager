import type { Database } from "bun:sqlite";
import { managerSender } from "./peers.chat.ts";
import type { ChatCtx, ChatMsg, LocalManager } from "./peers.chat.types.ts";
import { getContact, type Contact } from "./peers.contacts.ts";
import { deviceOfHandle, managerHandle } from "./peers.directory.ts";
import { noteBudget, recentTurns, wakePace } from "./peers.pace.ts";
import { mayReach } from "./peers.perms.ts";
import { getReview, messageSettings, ownerSentTo, setDesk, type DeskState } from "./peers.review.ts";
import { talkRefusal } from "./peers.settings.ts";
import { announce, getThread, type ArrivalKind } from "./peers.thread.ts";
import type { Identity } from "./peers.types.ts";

// What the two ways to answer another device's message share: the manager itself (peers.direct.ts) and the reply desk (peers.desk.ts).

export interface Job { seq: number; kind: string; from_device: string; msg_id: string; target: string; thread_id: string }
/** The open work of these kinds, oldest first. A normal wake that the pace still holds back is left out, unless `held` asks for all: a message turn has its own pace. */
export function openJobs(db: Database, kinds: readonly string[], held = false): Job[] {
  const jobs = db.query(`SELECT seq, kind, from_device, msg_id, target, thread_id FROM work WHERE done = 0 AND kind IN (${kinds.map(() => "?").join(",")}) ORDER BY seq`).all(...kinds) as Job[];
  if (held) return jobs;
  const now = Date.now(), goes = new Map<string, boolean>(); // asked once per conversation
  return jobs.filter((j) => {
    if (j.kind !== "wake" || ownerSentTo(getReview(db, j.from_device, j.msg_id))) return true; // his Yes has no pace
    const key = `${j.from_device} ${j.thread_id} ${j.target}`;
    if (!goes.has(key)) goes.set(key, wakePace(db, j, now).at <= now);
    return goes.get(key)!;
  });
}
/** The jobs in the order they are given: of the device with the fewest turns lately first, so that a flood of one keeps no other waiting; each device's own stay in order. */
export function fairly(db: Database, jobs: readonly Job[], now: number): Job[] {
  const had = new Map([...new Set(jobs.map((j) => j.from_device))].map((d) => [d, recentTurns(db, d, now)]));
  return [...jobs].sort((a, b) => had.get(a.from_device)! - had.get(b.from_device)!);
}

export const bodyOf = (db: Database, device: string, id: string): ChatMsg | null => {
  const row = db.query("SELECT body FROM messages WHERE from_device = ? AND id = ? AND json_valid(body)").get(device, id) as { body: string } | null;
  const m = row ? (JSON.parse(row.body) as ChatMsg) : null;
  return m?.k === "msg" ? m : null;
};

export type Gate = { ok: true; contact: Contact; manager: LocalManager; hidden: boolean } | { ok: false; why: string; silent?: boolean; /** Until the owner resumes it: the stop-all switch, or a paused budget. */ hold?: boolean; /** The message waits for the owner (the caller puts it in review state "waiting"), not a desk answer. */ owner?: boolean };

/**
 * Whether an answer to this message may go out now, written `by` the manager itself or the reply desk. Asked before a run and again
 * before the desk's reply is sent. `silent`: a blocked or gone device. A message the owner passed on by hand (kind "talk") needs no
 * call grant and no switch, as with Forward. How soon it may go is not asked here (peers.pace.ts).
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
  // Central reads messages and does not answer them (#326): nobody replies in its name either.
  if (manager.central && by === "desk") return { ok: false, why: "no automatic reply goes out for Central; it waits for the owner in Inbox", owner: true };
  const talk = talkRefusal(db, managerSender(me, manager), thread.members);
  if (talk) return { ok: false, why: talk, hold: messageSettings(db).stopAll };
  const hidden = me.hiddenProjects.includes(manager.project);
  const reach = j.kind === "talk" ? !contact.perms?.deny?.includes(manager.project) : mayReach(contact, manager.project, "call");
  if (hidden || !reach) return no("this device may not message that project's managers");
  const paused = ctx.paused?.(manager.id) ?? false;
  noteBudget(db, j.target, paused);
  if (paused) return { ok: false, why: "the manager is paused by its budget", hold: true };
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

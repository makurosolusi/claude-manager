import type { Database } from "bun:sqlite";
import { cleanLine } from "../nodes/nodes.text.ts";
import { searchMessages } from "../peers/peers.chat.ts";
import { listContacts } from "../peers/peers.contacts.ts";
import { isHuman, storedMessage, type Thread } from "../peers/peers.thread.ts";
import { auditPage, changeSettings, parseReviewId, REVIEW_STATES, reviewAct, reviewId, reviewList, type ReviewVerb } from "../peers/peers.review.command.ts";
import { waitOf } from "../peers/peers.pace.ts";
import { getReview, type DeskState, type ReviewRow, type ReviewState } from "../peers/peers.review.ts";
import { settingsView } from "../peers/peers.settings.ts";
import { isAuto, type ChatCtx, type ChatMsg, type LocalManager } from "../peers/peers.chat.types.ts";
import { allEntries, deviceOfHandle, managerHandle } from "../peers/peers.directory.ts";
import { labelTail } from "../peers/peers.handle.ts";
import type { Identity } from "../peers/peers.types.ts";
import { fail, trim } from "./policy.api.ts";
import { maskDeep, maskPaths } from "./privacy.state.ts";

// The friend-message review queue under /api/peers (peers.api.ts checks who may call; of the writes a paired
// phone has forward, reject and reject-block, an agent none). The same functions run behind `claude-manager peers review | forward | ...`.
//   GET   /api/peers/review?state=waiting   { items, settings, untrusted }   (overdue items first become "expired"); an item, like a message
//         of a thread, says with why? and goesAt? (ms) what keeps it from its manager and until when (peers.pace.ts WaitWhy)
//   POST  /api/peers/{forward,message,redirect,reject,reject-block}   { id: "<device>:<msg>", to? }   -> { item, delivered, relay? }
//         forward: yes, the manager does it; message: the manager only reads and answers it (Central only reads), nothing is decided
//   GET | PATCH /api/peers/message-settings   { talk, direct, stopAll, expiryDays } or { talk, device | manager }   -> the settings + devicesOff
//   GET   /api/peers/audit?before=<seq>      { entries }   (ids and reason codes, never message text)
//   GET   /api/peers/search?q=<text>         { hits }      (at most 50, newest first; the text is other devices' words)

const REVIEW_ROUTE = /^\/api\/peers\/(review|audit|search|message-settings|forward|message|redirect|reject|reject-block)$/;
/** The review verbs the owner may run: POST routes, but the last is PATCH. */
export const REVIEW_WRITE_VERBS = ["forward", "message", "redirect", "reject", "reject-block", "message-settings"] as const;
const BAD_REQUEST = 400;

export const reviewVerbOf = (pathname: string): string | undefined => REVIEW_ROUTE.exec(trim(pathname))?.[1];
export const isReviewRoute = (pathname: string): boolean => REVIEW_ROUTE.test(trim(pathname));
/** True for a write on a review route: POST on a verb, PATCH on the settings. */
export function isReviewWrite(method: string, pathname: string): boolean {
  const v = reviewVerbOf(pathname);
  return v !== undefined && (v === "message-settings" ? method === "PATCH" : method === "POST" && (REVIEW_WRITE_VERBS as readonly string[]).includes(v));
}

/** The routes a GET answers: the list, the audit and the settings (the four action verbs are POST only). */
export const isReadVerb = (verb: string): boolean => verb === "review" || verb === "audit" || verb === "search" || verb === "message-settings";
const str =(v: unknown): string => (typeof v === "string" ? v : "");

/**
 * One item for the page: names come from the contact list, all other text is another device's and must be rendered as text. The
 * message's text and file reference come with it, read by (sender, id), so a message deep in a busy thread still shows.
 */
function itemOf(db: Database, r: ReviewRow, names: Map<string, string>) {
  const m = storedMessage(db, r.fromDevice, r.msgId);
  return { id: reviewId(r), ...r, tag: r.fromDevice.slice(0, 4), name: names.get(r.fromDevice) ?? null, text: m?.text ?? null, file: m?.file ?? null };
}

/** `me` (this device's id) is needed by search only, to label each sender as this device knows it. */
export function reviewRead(db: Database, verb: string, url: URL, me = ""): Response {
  if (verb === "message-settings") return Response.json(settingsView(db));
  if (verb === "search") return Response.json({ untrusted: true, hits: searchMessages(db, me, url.searchParams.get("q") ?? "") });
  if (verb === "audit") {
    const raw = url.searchParams.get("before");
    const before = raw === null ? undefined : Number(raw);
    if (before !== undefined && !Number.isSafeInteger(before)) return fail(BAD_REQUEST, "before must be the seq of the last row you saw");
    return Response.json({ untrusted: true, entries: auditPage(db, before) });
  }
  const state = url.searchParams.get("state") ?? "waiting";
  if (!(REVIEW_STATES as readonly string[]).includes(state)) return fail(BAD_REQUEST, `state is one of ${REVIEW_STATES.join(", ")}`);
  const names = new Map(listContacts(db).map((c) => [c.deviceId, c.name]));
  return Response.json({ untrusted: true, items: maskDeep(reviewList(db, state as ReviewState).map((r) => itemOf(db, r, names))), settings: settingsView(db) });
}

// What the one-page Inbox adds to the thread list and the thread view: who wrote, for people to read (never senderLabel, which is
// written for models), and what a message needs from the owner. Every name and text here is another device's: plain data, cut.

const PREVIEW_MAX = 140;
const NAME_MAX = 40;
const PROJECT_MAX = 60;
const ASK_MAX = 200;

export interface PeerPerson { name: string; animal: string | null; device: string; project: string | null }
type MsgRow = { from_device: string; id: string; body: string };

const cut = (s: string, max: number): string => cleanLine(maskPaths(s), max); // masked whole first, so a cut cannot leave half a path
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const key = (device: string, id: string): string => `${device}:${id}`;
/** The newest chat message of a thread matching `where`, or null. */
const newestMsg = (db: Database, threadId: string, where = "", ...args: string[]): (MsgRow & { rowid: number; msg: ChatMsg }) | null => {
  const r = db.query(`SELECT rowid, from_device, id, body FROM messages WHERE thread_id = ? AND json_valid(body) AND json_extract(body, '$.k') = 'msg' AND json_type(body, '$.from.handle') = 'text' ${where} ORDER BY at DESC, rowid DESC LIMIT 1`).get(threadId, ...args) as (MsgRow & { rowid: number }) | null;
  return r ? { ...r, msg: JSON.parse(r.body) as ChatMsg } : null;
};

/** Built once per request: the names of everyone this device knows, and the two readers the thread routes use. */
export function inboxView(db: Database, me: Identity, managers: readonly LocalManager[]) {
  const contacts = new Map(listContacts(db).map((c) => [c.deviceId, c]));
  const entries = new Map(allEntries(db, me, managers).map((e) => [e.handle, e]));
  /** Written to Central, which reads messages and does not answer them (#326). */
  const reads = (r: ReviewRow): boolean => managers.some((m) => m.central && managerHandle(me.deviceId, m.label) === r.target);

  function person(handle: string): PeerPerson {
    const id = deviceOfHandle(handle);
    const here = id === me.deviceId;
    const device = cut(here ? me.name : contacts.get(id)?.name ?? "Unknown device", NAME_MAX);
    const tail = handle.slice(handle.indexOf("/") + 1);
    if (isHuman(handle) || tail === "terminal") return { name: here ? "You" : device, animal: null, device, project: null };
    const e = entries.get(handle);
    const name = e?.call ? capital(e.call) : e?.name ?? labelTail(tail);
    return { name: cut(name, NAME_MAX), animal: e?.animal ?? null, device, project: e ? cut(e.project, PROJECT_MAX) : null };
  }

  /**
   * Friends' messages that answer a question of ours: still "direct", and newer than our last message that is not the reply desk's,
   * when a manager here wrote that one and did not get the answer itself. Keys are "<device>:<msg>".
   */
  function answers(threadId: string): Set<string> {
    const asked = newestMsg(db, threadId, "AND from_device = ? AND json_extract(body, '$.data.auto') IS NOT 1", me.deviceId);
    const from = asked?.msg.from.handle;
    if (!asked || !from || isHuman(from) || from.endsWith("/terminal")) return new Set();
    const rows = db.query(`SELECT r.from_device, r.msg_id FROM review r JOIN messages m ON m.from_device = r.from_device AND m.id = r.msg_id
      WHERE r.thread_id = ? AND r.state = 'direct' AND COALESCE(r.desk, '') NOT IN ('manager', 'manager-running') AND m.rowid > ?`).all(threadId, asked.rowid) as { from_device: string; msg_id: string }[];
    // An own device's message has a row only to say how it went: it never asks for a tap.
    return new Set(rows.filter((r) => { const c = contacts.get(r.from_device); return c?.blocked === false && c.trust !== "mine"; }).map((r) => key(r.from_device, r.msg_id)));
  }

  /**
   * "running" while an answer is queued or being written, by the manager ("manager" once it is done) or the reply desk, and
   * "manager-running" when Central is to read it or reads it now; else how it went for that message.
   */
  function deskOf(r: ReviewRow | null): DeskState | null {
    if (!r) return null;
    const busy = reads(r) ? "manager-running" : "running";
    if (r.desk === "manager-running") return busy;
    const queued = db.query("SELECT 1 FROM work WHERE kind IN ('desk', 'talk', 'reply') AND done = 0 AND from_device = ? AND msg_id = ?").get(r.fromDevice, r.msgId);
    return queued ? busy : r.desk;
  }

  return {
    thread(t: Thread) {
      const others = t.members.filter((h) => deviceOfHandle(h) !== me.deviceId);
      // A device that is no contact any more counts as a friend's: never as the owner's own.
      const kind = !others.length ? "local" : others.some((h) => contacts.get(deviceOfHandle(h))?.trust !== "mine") ? "friend" : "mine";
      const managersHere = t.members.filter((h) => !isHuman(h) && !h.endsWith("/terminal"));
      const people = (kind !== "local" ? others : managersHere.length ? managersHere : t.members).map(person);
      const newest = newestMsg(db, t.id);
      const last = newest && { text: cut(String(newest.msg.text ?? ""), PREVIEW_MAX), who: person(newest.msg.from.handle), mine: newest.from_device === me.deviceId, auto: isAuto(newest.msg) };
      const waiting = (db.query("SELECT COUNT(*) AS n FROM review WHERE thread_id = ? AND state = 'waiting' AND expires_at > ?").get(t.id, Date.now()) as { n: number }).n + answers(t.id).size;
      const latest = db.query("SELECT r.from_device, r.msg_id FROM review r JOIN messages m ON m.from_device = r.from_device AND m.id = r.msg_id WHERE r.thread_id = ? ORDER BY m.at DESC, m.rowid DESC LIMIT 1").get(t.id) as { from_device: string; msg_id: string } | null;
      return { kind, people, last, waiting, desk: latest ? deskOf(getReview(db, latest.from_device, latest.msg_id)) : null };
    },
    /** The extra fields of the messages of one thread. */
    messages(threadId: string) {
      const open = answers(threadId);
      return (m: { device: string; id: string; from: { handle: string }; auto?: boolean }) => {
        const r = getReview(db, m.device, m.id);
        const review = r && {
          id: reviewId(r), state: r.state === "waiting" && r.expiresAt <= Date.now() ? "expired" as const : r.state, ask: r.ask === null ? null : cut(r.ask, ASK_MAX),
          expiresAt: r.expiresAt, ...(open.has(key(r.fromDevice, r.msgId)) ? { answer: true as const } : {}),
        };
        // Queued behind something is not "is replying": `why` says what it waits for, and `goesAt` until when.
        return { who: person(m.from.handle), auto: m.auto === true, review, desk: deskOf(r), ...(r && reads(r) ? { reads: true as const } : {}), ...waitOf(db, me.deviceId, m.device, m.id, managers, me.hiddenProjects) };
      };
    },
  };
}

/** What a write really does: `reject` with `block: true` is `reject-block`. */
export const verbDone = (verb: string, body: Record<string, unknown>): string => (verb === "reject" && body.block === true ? "reject-block" : verb);

export async function reviewWrite(ctx: ChatCtx, db: Database, verb: string, body: Record<string, unknown>): Promise<Response> {
  if (verb === "message-settings") return Response.json(changeSettings(db, body));
  const ref = parseReviewId(db, str(body.id)); // a CliError becomes a plain answer in withPeers
  const r = await reviewAct(ctx, db, verbDone(verb, body) as ReviewVerb, ref, str(body.to));
  return Response.json({ ...r, item: itemOf(db, r.item, new Map(listContacts(db).map((c) => [c.deviceId, c.name]))) });
}

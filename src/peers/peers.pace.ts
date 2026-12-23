import type { Database } from "bun:sqlite";
import {
  AUTO_TURN_LIMIT, AUTO_TURN_SLOW, BUSY_AFTER_MS, DAY_TURNS, HOUR_GAP_MS, HOUR_TURNS, LOOP_GAP_MS, NEW_THREADS_PER_HOUR, OWNER_TURNS, RATE_WINDOW_MS,
  REPEAT_LOOK_BACK, REVIEW_RATE_PER_HOUR, WAKE_GAP_MS, type ChatMsg, type LocalManager,
} from "./peers.chat.types.ts";
import { getContact } from "./peers.contacts.ts";
import { deviceOfHandle, managerHandle } from "./peers.directory.ts";
import { mayReach } from "./peers.perms.ts";
import { DAY_MS, getReview, messageSettings } from "./peers.review.ts";
import { isDirect, talkRefusal } from "./peers.settings.ts";

// How fast other machines may cause turns here (T-1029). Nothing is refused: what is too much waits and goes in later, by itself or when
// the owner lets it in. The numbers are in peers.chat.types.ts.
//   loop       machine messages in a row in one conversation; a person writing on either side starts it again
//   hour, day  turns one device caused, whoever it says wrote them: its word that a person did never counts here
// Turns given are kept in `meta` ("pace:<device>"), because the daily cleaning drops `rate` rows after an hour.

/** Why a message is not with its manager yet, for the owner's pages. "loop" without a time: it waits for a person. */
export type WaitWhy = "busy" | "loop" | "hour" | "day" | "stopped" | "off" | "terminal" | "budget";
export interface Pace { /** From when the next turn may go; Infinity: only once a person writes. */ at: number; why: "loop" | "hour" | "day" | null }
export interface Wait { goesAt?: number; why?: WaitWhy }

const GO: Pace = { at: 0, why: null };
/** `since`: when the owner last let this device start again. `turns`: when and in which conversation, oldest first, at most DAY_TURNS. */
interface Given { since: number; turns: [number, string][] }
const givenKey = (device: string): string => `pace:${device}`;
const metaOf = (db: Database, key: string): string | null => (db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null)?.value ?? null;
const setMeta = (db: Database, key: string, value: string): void =>
  void db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);

function givenTo(db: Database, device: string, now: number): Given {
  const raw = metaOf(db, givenKey(device));
  const g = raw ? (JSON.parse(raw) as Given) : { since: 0, turns: [] }; // only this file writes it
  return { since: g.since, turns: g.turns.filter(([at]) => at > now - DAY_MS) };
}

const autoTurns = (db: Database, threadId: string): number =>
  (db.query("SELECT auto_turns AS n FROM threads WHERE id = ?").get(threadId) as { n: number } | null)?.n ?? 0;

/** The latest of the rules that hold. `turns`: when the device's turns of the last day were, oldest first; `since`: when the hour started again; `here` and `last`: what the gaps count from. */
function paceBy(count: number, turns: readonly number[], since: number, here: number, last: number, now: number): Pace {
  const rules: Pace[] = [GO];
  if (count >= AUTO_TURN_LIMIT) return { at: Infinity, why: "loop" };
  if (count > AUTO_TURN_SLOW) rules.push({ at: here + LOOP_GAP_MS, why: "loop" });
  if (turns.filter((at) => at > Math.max(now - RATE_WINDOW_MS, since)).length >= HOUR_TURNS) rules.push({ at: last + HOUR_GAP_MS, why: "hour" });
  if (turns.length >= DAY_TURNS) rules.push({ at: turns[turns.length - DAY_TURNS]! + DAY_MS, why: "day" });
  return rules.reduce((a, b) => (b.at > a.at ? b : a));
}

/** When `device`'s messages in this conversation may cause their next turn (a message turn, or a run of the reply desk). `at` <= now: go. */
export function paceOf(db: Database, device: string, threadId: string, now = Date.now()): Pace {
  const { since, turns } = givenTo(db, device, now);
  return paceBy(autoTurns(db, threadId), turns.map(([at]) => at), since, turns.findLast(([, t]) => t === threadId)?.[0] ?? 0, turns.at(-1)?.[0] ?? 0, now);
}

/** Counts one turn that `device`'s messages caused in this conversation. */
export function countTurn(db: Database, device: string, threadId: string, now = Date.now()): void {
  const g = givenTo(db, device, now);
  setMeta(db, givenKey(device), JSON.stringify({ since: g.since, turns: [...g.turns, [now, threadId] as [number, string]].slice(-DAY_TURNS) } satisfies Given));
}

/** How many turns this device had in the last hour: who had the fewest goes first. */
export const recentTurns = (db: Database, device: string, now = Date.now()): number => givenTo(db, device, now).turns.filter(([at]) => at > now - RATE_WINDOW_MS).length;

/** How many of this device's messages are queued now, for a manager or for the desk. */
export const openWork = (db: Database, device: string): number =>
  (db.query("SELECT COUNT(DISTINCT msg_id) AS n FROM work WHERE done = 0 AND kind IN ('desk', 'reply', 'wake', 'talk') AND from_device = ?").get(device) as { n: number }).n;

/** The newest turns that still count once the owner stepped in: OWNER_TURNS are free again. */
const afterOwner = <T>(turns: readonly T[]): T[] => turns.slice(-(DAY_TURNS - OWNER_TURNS));

export interface WakeJob { from_device: string; msg_id: string; target: string; thread_id: string }
/**
 * The same for a normal wake (peers.wake.ts), which several messages share and which is not counted when given: its gaps start at the
 * oldest message that waits, and its turns are the ten-second groups the device's earlier messages came in (one wake each at most).
 * It is the same for all messages of one conversation; one the owner said Yes to has no pace (the caller looks).
 */
export function wakePace(db: Database, j: WakeJob, now = Date.now()): Pace {
  const first = (db.query("SELECT MIN(at) AS at FROM work WHERE kind = 'wake' AND done = 0 AND from_device = ? AND target = ? AND thread_id = ?").get(j.from_device, j.target, j.thread_id) as { at: number | null }).at ?? now;
  const turns = getContact(db, j.from_device) === null ? [] : (db.query(`SELECT MIN(at) AS at FROM work WHERE kind = 'wake' AND done = 1 AND from_device = ? AND at > ?
    GROUP BY target, at / ${WAKE_GAP_MS} ORDER BY 1`).all(j.from_device, now - DAY_MS) as { at: number }[]).map((r) => r.at);
  const { since } = givenTo(db, j.from_device, now);
  const counted = [...afterOwner(turns.filter((at) => at <= since)), ...turns.filter((at) => at > since)];
  return paceBy(autoTurns(db, j.thread_id), counted, since, first, first, now);
}

/** A person wrote on either side: the machine messages in a row start again. A device can only claim it, so nothing else changes. */
export const personWrote = (db: Database, threadId: string): void =>
  void db.query("UPDATE threads SET auto_turns = 0, needs_owner_at = NULL WHERE id = ?").run(threadId);

/** The owner himself wrote here, or let this conversation go on: it starts again, and so does the hour of the devices in it. Their day goes on, with OWNER_TURNS left at least. */
export function ownerLetsGo(db: Database, threadId: string, now = Date.now()): void {
  personWrote(db, threadId);
  const members = db.query("SELECT handle FROM members WHERE thread_id = ?").all(threadId) as { handle: string }[];
  for (const device of new Set(members.map((m) => deviceOfHandle(m.handle)))) setMeta(db, givenKey(device), JSON.stringify({ since: now, turns: afterOwner(givenTo(db, device, now).turns) } satisfies Given));
}

/**
 * True when a machine wrote the same text among its last messages in this conversation today: no turn for it, or two managers thank each
 * other for ever. A message with a file is never one.
 */
export function isRepeat(db: Database, device: string, msg: ChatMsg, now = Date.now()): boolean {
  const text = (msg.text ?? "").trim();
  if (!text || msg.from.human === true || (msg.data as { file?: unknown } | null | undefined)?.file) return false;
  const rows = db.query(`SELECT json_extract(body, '$.text') AS text FROM messages WHERE thread_id = ? AND from_device = ? AND id != ? AND at > ? AND json_valid(body)
    AND json_extract(body, '$.k') = 'msg' AND json_extract(body, '$.from.handle') = ? ORDER BY rowid DESC LIMIT ${REPEAT_LOOK_BACK}`).all(msg.thread, device, msg.id, now - DAY_MS, msg.from.handle) as { text: unknown }[];
  return rows.some((r) => typeof r.text === "string" && r.text.trim() === text);
}

/** When a message over the arrival limits may go on to its manager; `now` once this hour's count is below both limits. */
export function limitFreeAt(db: Database, device: string, now = Date.now()): number {
  const freeAt = (key: string, max: number): number => {
    if (max < 1) return Infinity;
    const nth = db.query("SELECT at FROM rate WHERE key = ? ORDER BY at DESC LIMIT 1 OFFSET ?").get(key, max - 1) as { at: number } | null;
    return Math.max(now, (nth?.at ?? 0) + RATE_WINDOW_MS);
  };
  return Math.max(freeAt(`review:${device}`, getContact(db, device)?.perms?.ratePerHour ?? REVIEW_RATE_PER_HOUR), freeAt(`thread:${device}`, NEW_THREADS_PER_HOUR));
}

const budgetKey = (target: string): string => `budget:${target}`;
/** Keeps for the owner's pages, which run in another process, that this manager is paused by its budget. */
export function noteBudget(db: Database, target: string, paused: boolean): void {
  if ((metaOf(db, budgetKey(target)) !== null) === paused) return;
  if (paused) setMeta(db, budgetKey(target), "1");
  else db.query("DELETE FROM meta WHERE key = ?").run(budgetKey(target));
}

const IDLE = new Set(["waiting", "suspended"]);
const waits = (p: Pace): Wait => (p.why === null ? {} : { why: p.why, ...(Number.isFinite(p.at) ? { goesAt: p.at } : {}) });

/**
 * Why the message `id` of `device` is not with its manager yet, and from when it goes there by itself; empty when nothing holds it, or it
 * is the owner's to decide. For one that ended without the manager: why, as far as that still holds. `hidden`: the projects kept from everyone.
 */
export function waitOf(db: Database, me: string, device: string, id: string, managers: readonly LocalManager[], hidden: readonly string[] = [], now = Date.now()): Wait {
  const job = db.query("SELECT kind, from_device, msg_id, target, thread_id, at FROM work WHERE done = 0 AND kind IN ('desk', 'talk', 'reply', 'wake') AND from_device = ? AND msg_id = ? ORDER BY seq DESC LIMIT 1").get(device, id) as (WakeJob & { kind: string; at: number }) | null;
  if (device === me) { // our managers with each other: a busy one hears of it anyway, so only the loop holds one back
    const p = job ? wakePace(db, job, now) : GO;
    return p.at > now ? waits(p) : {};
  }
  const r = getReview(db, device, id), c = getContact(db, device);
  if (!r || !c || c.blocked || c.state !== "active" || (r.state !== "direct" && r.state !== "waiting")) return {};
  if (!job && (r.ask !== null || r.desk === "manager" || r.desk === "manager-running")) return {};
  const m = managers.find((x) => managerHandle(me, x.label) === r.target);
  const terminal = m?.shut === true && m.status !== "exited";
  const ended = !job && r.state === "direct";
  if (ended && r.desk === "replied") return terminal ? { why: "terminal" } : {};
  if (ended && r.desk !== "off") return {};
  if (messageSettings(db).stopAll) return { why: "stopped" };
  const members = (db.query("SELECT handle FROM members WHERE thread_id = ?").all(r.threadId) as { handle: string }[]).map((x) => x.handle);
  const shut = m && job?.kind !== "talk" && (hidden.includes(m.project) || !mayReach(c, m.project, "call"));
  if (shut || talkRefusal(db, { handle: r.target, name: "" }, members)) return { why: "off" };
  if (metaOf(db, budgetKey(r.target)) !== null) return { why: "budget" };
  if (ended) return {};
  const wake = job?.kind === "wake" || (!job && c.trust === "mine");
  const pace = () => (wake && !isDirect(messageSettings(db), c) ? wakePace(db, job ?? { from_device: device, msg_id: id, target: r.target, thread_id: r.threadId }, now) : paceOf(db, device, r.threadId, now));
  if (!job) { // state "waiting", with nothing to decide
    if (r.held === "limit") {
      const at = limitFreeAt(db, device, now);
      const p = at > now ? { at, why: "hour" as const } : pace();
      return p.at > now ? waits(p) : { why: "busy" };
    }
    if (r.held === "unable") return { why: terminal ? "terminal" : "busy" };
    return isDirect(messageSettings(db), c) ? {} : { why: "off" };
  }
  const p = job.kind === "talk" ? GO : pace();
  if (p.at > now) return waits(p);
  return (m && !IDLE.has(m.status)) || now - job.at > BUSY_AFTER_MS ? { why: "busy" } : {};
}

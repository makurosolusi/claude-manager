import type { Database } from "bun:sqlite";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { callerOf } from "../control/control.caller.ts";
import { listAudit, writeAudit, type AuditEntry } from "./peers.audit.ts";
import { canonicalId, showId } from "./peers.crypto.ts";
import { isThreadId, TEXT_MAX, type ChatCtx } from "./peers.chat.types.ts";
import { findContact, getContact } from "./peers.contacts.ts";
import { deviceOfHandle, managerHandle, stateManagers } from "./peers.directory.ts";
import { openPeersDb } from "./peers.db.ts";
import { ensureIdentity } from "./peers.identity.ts";
import { blockDevice, type RelayStep } from "./peers.link.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { expireWaiting, forward, getReview, givenToManager, listReview, nextState, redirect, reject, rejectAndBlock, saveMessageSettings, type MessageSettings, type ReviewRow, type ReviewState } from "./peers.review.ts";
import { ctxDir, RelayError, type PeersCtx } from "./peers.relay.ts";
import { setTalk, settingsView, talkRefusal, type SettingsView } from "./peers.settings.ts";
import { ownerLetsGo, waitOf, type Wait } from "./peers.pace.ts";
import { deliverMessage, deliverReviewed, getThread, isHuman, storedMessage } from "./peers.thread.ts";
import { postMessage } from "./peers.chat.ts";

// The review queue of friends' messages, as the owner's verbs: `peers review | forward | redirect | reject | messages | audit`.
// The dashboard's /api/peers/{review,forward,redirect,reject,reject-block,message-settings,audit} call the same functions here, so
// the two cannot differ. Owner only: a manager must not approve its own incoming messages.

export const REVIEW_VERBS = new Set(["review", "forward", "message", "redirect", "reject", "messages", "audit", "mute"]);

export const REVIEW_USAGE = `  peers review [--state waiting|direct|forwarded|redirected|rejected|expired|limited] [--json]
                                      (owner only) Requests from other devices that wait for your yes; --state direct lists the other messages.
                                      A manager only answers them; nothing is done before your yes. Each shows as <device>/<id>.
  peers forward <device>/<id>         (owner only) Yes: give one message to the manager it was written to, which then does what it asks.
  peers message <device>/<id>         (owner only) Give one message to its manager as a message now: it can answer it, not act on it (Central only reads).
                                      A conversation that slowed down or stopped after many machine messages goes on.
  peers redirect <device>/<id> --to <manager>
                                      (owner only) Give a message to another manager instead; --to is its handle (<device>/<name>).
  peers reject <device>/<id> [--block]
                                      (owner only) No: turn a message away; --block also blocks that device.
  peers messages settings [--talk on|off] [--direct on|off] [--stop-all on|off] [--expiry-days N]
                                      (owner only) Show or change: managers may talk to friends, messages from other devices go to the manager
                                      itself (on by default; off: friends get an automatic reply), stop all manager messages, days a message waits.
  peers messages settings --talk on|off --device <device> | --manager <device>/<name>
                                      (owner only) Let one device's managers, or one manager, talk with other managers, or not.
  peers mute <device|thread> [--for 1h|8h|1d|forever] | --off
                                      (owner only) No sound and no Telegram for that device's or thread's arriving messages; they are still kept and answered. Default --for 8h.
  peers audit [--before <cursor>] [--json]
                                      (owner only) Who let which message through, turned it away or let it expire (ids and codes only); <cursor> is the number at the start of the last row you saw.`;

export type ReviewVerb = "forward" | "message" | "redirect" | "reject" | "reject-block";
export const REVIEW_STATES: readonly ReviewState[] = ["waiting", "forwarded", "redirected", "rejected", "expired", "limited", "direct"];
export const MAX_EXPIRY_DAYS = 365;
const MAX_HANDLE = 200;
const DEVICE_ID_LEN = 16;

export interface ReviewRef { device: string; msg: string }

/** The message `device` + `msg` name: the device may be an id, its start or a name; an unlinked device must be given by full id. */
export function reviewRef(db: Database, device: string, msg: string): ReviewRef {
  const d = device.trim();
  const m = msg.trim().toUpperCase();
  if (!d || !m) throw new CliError("expected <device>/<msg>", 1, "invalid");
  let id = canonicalId(d);
  try {
    id = findContact(db, d).deviceId;
  } catch (err) {
    if (!(err instanceof CliError) || id.length !== DEVICE_ID_LEN) throw err; // an unlinked device is no contact: its waiting items are still named by full id
  }
  return { device: id, msg: m };
}

const REF_SEP = ":";
/** The id the API gives an item and takes back: "<device>:<msg>". */
export const reviewId = (r: Pick<ReviewRow, "fromDevice" | "msgId">): string => `${r.fromDevice}${REF_SEP}${r.msgId}`;
export const parseReviewId = (db: Database, id: string, sep = REF_SEP): ReviewRef => {
  const at = id.lastIndexOf(sep);
  if (at < 1) throw new CliError(`expected <device>${sep}<msg>`, 1, "invalid");
  return reviewRef(db, id.slice(0, at), id.slice(at + 1));
};

/** `told`: the friend was sent the No to its request (only set when a request was turned down). */
export interface ReviewResult { item: ReviewRow; delivered: boolean; relay?: RelayStep; told?: boolean }

export const SAID_NO = "The owner said no to this request.";
/** A No on another card of the same conversation within this time is not said again. */
const SAID_NO_ONCE_MS = 60_000;

/**
 * Tells the friend whose request was turned down, as an automatic message of the manager it wrote to: like the desk's replies only when
 * nobody else is in the conversation, so it wakes no one. The No itself stands also when this can't be sent; the reason is logged.
 */
async function tellNo(ctx: ChatCtx, db: Database, r: ReviewRow): Promise<boolean> {
  const me = (await ensureIdentity(ctxDir(ctx))).deviceId;
  const t = getThread(db, r.threadId);
  const c = getContact(db, r.fromDevice);
  if (!t || !c || c.blocked || c.state !== "active" || !t.members.includes(r.target) || !t.members.every((h) => [me, r.fromDevice].includes(deviceOfHandle(h)))) return false;
  const m = (ctx.managers?.() ?? stateManagers()).find((x) => managerHandle(me, x.label) === r.target);
  // Claimed before the send, so several No's at once (this process or another) still say it once.
  const key = `no:${t.id}:${r.fromDevice}`;
  const now = Date.now();
  const claim = db.query("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2 WHERE CAST(value AS INTEGER) <= ?3").run(key, String(now), now - SAID_NO_ONCE_MS);
  if (!claim.changes) return true;
  const unclaim = () => db.query("DELETE FROM meta WHERE key = ?").run(key);
  try {
    const sent = await postMessage(ctx, db, t.id, { handle: r.target, name: m?.call || m?.name || r.target.slice(r.target.indexOf("/") + 1) }, SAID_NO, undefined, "desk");
    if (sent.notes.length) unclaim();
    return !sent.notes.length;
  } catch (err) {
    unclaim();
    ctx.log?.(`peers: could not tell ${r.fromDevice} about the owner's no to ${r.msgId}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/**
 * A target on this device must be a real manager whose project the sender may reach (not hidden from friends, not denied to it); otherwise
 * the wake would drop the message after the owner was told it was woken. A redirect to a manager that does not exist is refused too.
 * A target on another device is not checked here: that device decides.
 */
async function checkLocalTarget(ctx: ChatCtx, db: Database, verb: ReviewVerb, from: string, target: string): Promise<void> {
  const me = await ensureIdentity(ctxDir(ctx));
  if (deviceOfHandle(target) !== me.deviceId || isHuman(target)) {
    if (verb === "message") throw new CliError(`${target} is not a manager on this device`, 1, "invalid");
    return;
  }
  const m = (ctx.managers?.() ?? stateManagers()).find((x) => managerHandle(me.deviceId, x.label) === target);
  if (!m) {
    if (verb !== "forward") throw new CliError(`${target} is not a manager on this device`, 1, "invalid");
    return;
  }
  if (me.hiddenProjects.includes(m.project) || getContact(db, from)?.perms?.deny?.includes(m.project)) throw new CliError(`${target} is in a project this device may not reach: it would not be woken`, 1, "conflict");
}

/**
 * Passes one waiting or undecided message on to its manager as a message, not as work: the manager reads it in a message turn and can only
 * answer or ask (peers.direct.ts). It decides nothing, so a card stays a card. What would stop the turn is said here, not found out later.
 * It also lets the conversation go on: the count of machine messages and the pace of the devices in it start again.
 */
async function giveMessage(ctx: ChatCtx, db: Database, cur: ReviewRow, now: number): Promise<ReviewResult> {
  const name = `${showId(cur.fromDevice)}/${cur.msgId}`;
  if (cur.state !== "waiting" && cur.state !== "direct") throw new CliError(`${name} was already ${cur.state}`, 1, "conflict");
  if (cur.desk === "manager-running") throw new CliError(`${cur.target} is answering ${name} now`, 1, "conflict");
  const me = (await ensureIdentity(ctxDir(ctx))).deviceId;
  await checkLocalTarget(ctx, db, "message", cur.fromDevice, cur.target);
  const c = getContact(db, cur.fromDevice);
  if (!c || c.blocked || c.state !== "active") throw new CliError(`${showId(cur.fromDevice)} is blocked or no longer linked`, 1, "conflict");
  const t = getThread(db, cur.threadId);
  const why = !t ? "its conversation is gone" : talkRefusal(db, { handle: cur.target, name: "" }, t.members);
  if (why) throw new CliError(why, 1, "conflict");
  ownerLetsGo(db, cur.threadId, now); // the owner stepped in: a stopped or slowed conversation goes on, with this message first
  const delivered = deliverMessage(db, me, cur.fromDevice, cur.msgId, now);
  writeAudit(db, { actor: "owner", action: "message", device: cur.fromDevice, thread: cur.threadId, msg: cur.msgId }, now);
  return { item: getReview(db, cur.fromDevice, cur.msgId)!, delivered };
}

/** Decides on one waiting or direct message. Forward and redirect then wake the manager (when it lives here); reject-block also blocks the device on the relay. */
export async function reviewAct(ctx: ChatCtx, db: Database, verb: ReviewVerb, ref: ReviewRef, to?: string): Promise<ReviewResult> {
  const now = Date.now();
  const cur = getReview(db, ref.device, ref.msg);
  if (!cur) throw new CliError(`no message ${showId(ref.device)}/${ref.msg} in the review list`, 1, "not_found");
  if (verb === "message") return giveMessage(ctx, db, cur, now);
  if (!nextState(cur.state, verb === "reject-block" ? "reject" : verb)) throw new CliError(`${showId(ref.device)}/${ref.msg} was already ${cur.state}`, 1, "conflict");
  const handle = to?.trim() ?? "";
  if (verb === "redirect" && (handle.length > MAX_HANDLE || !/^[^/\s]+\/\S/.test(handle) || /[\x00-\x1f\x7f]/.test(handle))) throw new CliError("redirect needs --to <device>/<manager>", 1, "invalid");
  if (verb === "forward" || verb === "redirect") await checkLocalTarget(ctx, db, verb, cur.fromDevice, verb === "redirect" ? handle : cur.target);
  const item = verb === "forward" ? forward(db, ref.device, ref.msg, now)
    : verb === "redirect" ? redirect(db, ref.device, ref.msg, handle, now)
    : verb === "reject" ? reject(db, ref.device, ref.msg, now)
    : rejectAndBlock(db, ref.device, ref.msg, now);
  if (!item) throw new CliError(`${showId(ref.device)}/${ref.msg} was decided meanwhile`, 1, "conflict");
  if (verb === "forward" || verb === "redirect") return { item, delivered: deliverReviewed(db, (await ensureIdentity(ctxDir(ctx))).deviceId, ref.device, ref.msg, now) };
  if (verb === "reject") return { item, delivered: false, ...(cur.state === "waiting" ? { told: await tellNo(ctx, db, item) } : {}) };
  const relay = (await blockDevice(ctx, db, ref.device)).relay; // the local block and cut-off are already done; this tells the relay
  return { item, delivered: false, relay };
}

/** Turns manager talk on or off for one device or one manager (`talk` with `device` or `manager`, nothing else), audited as the owner's. */
function changeTalkOf(db: Database, patch: Record<string, unknown>): SettingsView {
  const { device, manager, talk } = patch;
  if ((device === undefined) === (manager === undefined)) throw new CliError("give device or manager, not both", 1, "invalid");
  const name = device ?? manager;
  if (typeof name !== "string" || !name.trim()) throw new CliError(`${device === undefined ? "manager" : "device"} must be a name or id`, 1, "invalid");
  if (typeof talk !== "boolean") throw new CliError("talk must be true or false", 1, "invalid");
  if (patch.stopAll !== undefined || patch.expiryDays !== undefined || patch.direct !== undefined) throw new CliError("with a device or manager, only talk can change", 1, "invalid");
  const changed = setTalk(db, talk, device === undefined ? { manager: name } : { device: name });
  const at = changed.device ?? deviceOfHandle(changed.manager!);
  writeAudit(db, { actor: "owner", action: "settings", device: at, detail: `talk-${changed.device ? "device" : "manager"}-${talk ? "on" : "off"}` });
  return settingsView(db);
}

/** Changes the message settings; each field is checked, and the change is audited as the owner's. */
export function changeSettings(db: Database, patch: Record<string, unknown>): SettingsView {
  if (patch.device !== undefined || patch.manager !== undefined) return changeTalkOf(db, patch);
  const next: Partial<MessageSettings> = {};
  for (const k of ["talk", "stopAll", "direct"] as const) {
    if (patch[k] === undefined) continue;
    if (typeof patch[k] !== "boolean") throw new CliError(`${k} must be true or false`, 1, "invalid");
    next[k] = patch[k];
  }
  const d = patch.expiryDays;
  if (d !== undefined) {
    if (typeof d !== "number" || !Number.isInteger(d) || d < 1 || d > MAX_EXPIRY_DAYS) throw new CliError(`expiryDays must be a whole number from 1 to ${MAX_EXPIRY_DAYS}`, 1, "invalid");
    next.expiryDays = d;
  }
  if (!Object.keys(next).length) throw new CliError("give talk, direct, stopAll and/or expiryDays", 1, "invalid");
  saveMessageSettings(db, next);
  writeAudit(db, { actor: "owner", action: "settings", detail: Object.keys(next).sort().join(",") });
  return settingsView(db);
}

export const MUTE_FOREVER = Number.MAX_SAFE_INTEGER;
const MUTE_SPANS: Record<string, number> = { "1h": 3_600_000, "8h": 8 * 3_600_000, "1d": 86_400_000 };
/** The words `mute` takes for how long ("off" lifts it); the dashboard offers the same ones. */
export const MUTE_FOR = [...Object.keys(MUTE_SPANS), "forever", "off"] as const;

/** Mutes one contact (`device`) or one thread (`thread`) for a while, or lifts it ("off"). Muted: no sound and no Telegram; the review still queues. */
export function changeMute(db: Database, body: Record<string, unknown>, now = Date.now()): { device?: string; thread?: string; mutedUntil: number | null } {
  const { device, thread } = body;
  const span = body.for === undefined ? "8h" : body.for;
  if ((device === undefined) === (thread === undefined)) throw new CliError("give device or thread, not both", 1, "invalid");
  if (typeof span !== "string" || !(MUTE_FOR as readonly string[]).includes(span)) throw new CliError(`for is one of ${MUTE_FOR.join(", ")}`, 1, "invalid");
  const until = span === "off" ? null : span === "forever" ? MUTE_FOREVER : now + MUTE_SPANS[span]!;
  if (thread !== undefined) {
    if (typeof thread !== "string" || !isThreadId(thread) || !getThread(db, thread)) throw new CliError("no such thread", 1, "not_found");
    db.query("UPDATE threads SET muted_until = ? WHERE id = ?").run(until, thread);
    writeAudit(db, { actor: "owner", action: "mute", thread, detail: span });
    return { thread, mutedUntil: until };
  }
  if (typeof device !== "string" || !device.trim()) throw new CliError("device must be a name or id", 1, "invalid");
  const id = findContact(db, device).deviceId;
  db.query("UPDATE contacts SET muted_until = ? WHERE device_id = ?").run(until, id);
  writeAudit(db, { actor: "owner", action: "mute", device: id, detail: span });
  return { device: id, mutedUntil: until };
}

/** Who is muted now: device ids of contacts and ids of threads, with the time each mute ends. */
export function mutedNow(db: Database, now = Date.now()): { contacts: Map<string, number>; threads: Map<string, number> } {
  const rows = (sql: string) => new Map((db.query(sql).all(now) as { id: string; until: number }[]).map((r) => [r.id, r.until]));
  return {
    contacts: rows("SELECT device_id AS id, muted_until AS until FROM contacts WHERE muted_until > ?"),
    threads: rows("SELECT id, muted_until AS until FROM threads WHERE muted_until > ?"),
  };
}

/**
 * The list the owner sees: overdue items first become "expired". `why` and `goesAt`: what keeps a message from its manager and until when
 * (peers.pace.ts waitOf); `heldUntil` is the same time for one over an arrival limit, as pages of versions up to 3.31 read it.
 */
export function reviewList(db: Database, state: ReviewState = "waiting", now = Date.now()): (ReviewRow & Wait & { heldUntil?: number })[] {
  expireWaiting(db);
  const rows = listReview(db, state);
  const managers = rows.length ? stateManagers() : [];
  return rows.map((r) => {
    const wait = waitOf(db, deviceOfHandle(r.target), r.fromDevice, r.msgId, managers, [], now);
    return { ...r, ...wait, ...(r.held === "limit" && wait.goesAt !== undefined ? { heldUntil: wait.goesAt } : {}) };
  });
}

export const auditPage = (db: Database, before?: number): AuditEntry[] => listAudit(db, before);

const OPTIONS = {
  json: { type: "boolean", default: false }, state: { type: "string" }, to: { type: "string" }, block: { type: "boolean", default: false }, before: { type: "string" },
  talk: { type: "string" }, direct: { type: "string" }, "stop-all": { type: "string" }, "expiry-days": { type: "string" }, device: { type: "string" }, manager: { type: "string" }, for: { type: "string" }, off: { type: "boolean", default: false },
} as const;
const need = (v: string | undefined, what: string): string => v ?? (() => { throw new CliError(`peers: expected ${what}\n${REVIEW_USAGE}`); })();
const onOff = (v: string | undefined, flag: string): boolean | undefined => {
  if (v === undefined) return undefined;
  if (v !== "on" && v !== "off") throw new CliError(`--${flag} takes on or off`);
  return v === "on";
};
const ASK_SHOW = 200;
const age = (ms: number): string => (ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : ms < 86_400_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.round(ms / 86_400_000)} d`);
const line = (r: ReviewRow, now: number): string => `${showId(r.fromDevice)}/${r.msgId}  ${r.state}  -> ${r.toHandle ?? r.target}  ${age(now - r.at)} ago${r.state === "waiting" ? `, ${r.held === "limit" ? "over the hourly limit: goes to the manager by itself" : `${r.held === "unable" ? "Central can't take it now, " : ""}expires in ${age(r.expiresAt - now)}`}` : ""}${r.ask ? `  asks: ${cleanLine(r.ask, ASK_SHOW)}` : ""}${givenToManager(r) ? "  given to the manager itself" : r.desk ? `  automatic reply: ${r.desk}` : ""}`;
/** The friend's own words under an item, whole: the ask is a model's line that the friend may have steered, these are what a yes covers. */
const words = (db: Database, r: ReviewRow): string => {
  const m = storedMessage(db, r.fromDevice, r.msgId);
  return m ? `${m.text.split("\n").map((l) => `\n    > ${cleanLine(l, TEXT_MAX)}`).join("")}${m.file ? `\n    (with a file: ${cleanLine(m.file.name, ASK_SHOW)})` : ""}` : "\n    (its text is no longer here)";
};
const settingsText = (s: SettingsView): string => `managers may talk to friends: ${s.talk ? "on" : "off"}\nmessages go to the manager itself: ${s.direct ? "on" : "off"}\nstop all manager messages: ${s.stopAll ? "on" : "off"}\nmessages wait: ${s.expiryDays} days`
  + `\ndevices whose managers may not talk: ${s.devicesOff.map(showId).join(", ") || "none"}\nmanagers turned off: ${s.managersOff.join(", ") || "none"}`;

/** Runs one review verb (owner only: a manager session is refused here and by the policy hook). */
export async function runReview(verb: string, args: string[], ctx: ChatCtx = {}): Promise<number> {
  if (callerOf().agent) throw new CliError(`peers ${verb} is owner-only: run it in your own terminal, not from a manager session`, 1, "conflict");
  const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  const out = (data: unknown, text: string) => console.log(values.json ? JSON.stringify(data) : text);
  const db = openPeersDb(ctx.dir);
  try {
    const now = Date.now();
    if (verb === "review") {
      const state = values.state ?? "waiting";
      if (!(REVIEW_STATES as readonly string[]).includes(state)) throw new CliError(`--state is one of ${REVIEW_STATES.join(", ")}`);
      const items = reviewList(db, state as ReviewState);
      return out(items.map((i) => ({ id: reviewId(i), ...i, text: storedMessage(db, i.fromDevice, i.msgId)?.text ?? null })), items.length ? items.map((i) => line(i, now) + words(db, i)).join("\n") : "Nothing waits for review."), 0;
    }
    if (verb === "audit") {
      const before = values.before === undefined ? undefined : Number(values.before);
      if (before !== undefined && !Number.isSafeInteger(before)) throw new CliError("--before takes the seq of the last row you saw");
      const rows = auditPage(db, before);
      return out(rows, rows.length ? rows.map((e) => `${e.seq}  ${new Date(e.at).toISOString()}  ${e.actor}  ${e.action}${e.device ? `  ${showId(e.device)}` : ""}${e.msg ? `/${e.msg}` : ""}${e.detail ? `  (${e.detail})` : ""}`).join("\n") : "The audit is empty."), 0;
    }
    if (verb === "mute") {
      const target = need(positionals[0], "<device|thread>");
      if (values.off && values.for !== undefined) throw new CliError("peers mute: give --for or --off, not both");
      const id = target.toUpperCase();
      const r = changeMute(db, { ...(isThreadId(id) && getThread(db, id) ? { thread: id } : { device: target }), for: values.off ? "off" : values.for }, now);
      return out(r, r.mutedUntil === null ? `Unmuted ${target}.` : `Muted ${target} ${r.mutedUntil === MUTE_FOREVER ? "for good" : `until ${new Date(r.mutedUntil).toISOString()}`}: no sound or Telegram; messages are still kept and answered.`), 0;
    }
    if (verb === "messages") {
      if (positionals[0] !== "settings") throw new CliError(`peers messages: expected "settings"\n${REVIEW_USAGE}`);
      const patch: Record<string, unknown> = { talk: onOff(values.talk, "talk"), direct: onOff(values.direct, "direct"), stopAll: onOff(values["stop-all"], "stop-all"), expiryDays: values["expiry-days"] === undefined ? undefined : Number(values["expiry-days"]), device: values.device, manager: values.manager };
      const changed = Object.values(patch).some((v) => v !== undefined);
      const s = changed ? changeSettings(db, patch) : settingsView(db);
      return out(s, settingsText(s)), 0;
    }
    const ref = need(positionals[0], "<device>/<msg>");
    const r = await reviewAct(ctx, db, (verb === "reject" && values.block ? "reject-block" : verb) as ReviewVerb, parseReviewId(db, ref, "/"), values.to);
    const past = { forward: "Let through", message: "Passed on as a message", redirect: `Redirected to ${values.to}`, reject: "Rejected", "reject-block": "Rejected and blocked" }[verb === "reject" && values.block ? "reject-block" : (verb as ReviewVerb)];
    const note = verb === "message" ? " The manager reads it in a turn of its own once it is idle, and can only answer it (Central only reads it)." : r.delivered ? " The manager is woken." : verb === "forward" || verb === "redirect" ? " It lives on another device or is not running here: nothing was woken." : "";
    return out({ ...r, id: reviewId(r.item) }, `${past}: ${showId(r.item.fromDevice)}/${r.item.msgId}.${note}${r.relay === "local-only" ? " The relay could not be told now; this device ignores that device either way." : ""}`), 0;
  } catch (err) {
    if (err instanceof RelayError) throw new CliError(`peers: ${err.message}`, 1, err.kind === "unreachable" ? "server" : "conflict");
    throw err;
  } finally {
    db.close();
  }
}

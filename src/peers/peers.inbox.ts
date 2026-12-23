import type { Database } from "bun:sqlite";
import { getContact, type Contact } from "./peers.contacts.ts";
import { open } from "./peers.crypto.ts";
import { deliverEarly, heardNow, keepEarly, type EarlyEnvelope } from "./peers.early.ts";
import { ensureIdentity } from "./peers.identity.ts";
import { acceptJoined, announceJoined, hasOpenInvite } from "./peers.invite.ts";
import { deviceKeysValid, type RelayDevice } from "./peers.keys.ts";
import { keepAttachment } from "./peers.files.ts";
import { getReview } from "./peers.review.ts";
import { takeIn } from "./peers.thread.ts";
import { INCOMING_MAX, type ChatCtx } from "./peers.chat.types.ts";
import { PEOPLE_VERSION } from "../people/people.types.ts";
import { dropRelayLink, refuseCancelledJoin } from "./peers.link.ts";
import { handleMesh, isMeshKind, meshJoined, refuseMeshJoin } from "./peers.mesh.ts";
import { ctxDir, expectOk, INBOX_WAIT_MAX_S, relayCall, type PeersCtx } from "./peers.relay.ts";
import type { Identity } from "./peers.types.ts";

// Receiving: fetch what the relay holds, drop what is not from a trusted, unblocked contact, open the rest.
// A message from a device that is not a contact is only read as an invite answer (see acceptJoined).

/** A message whose handling fails (a busy database, mostly) is tried this often, this far apart, before it is given up. */
export const TRIES = 3;
export const RETRY_MS = 15_000;

interface Queued extends EarlyEnvelope { seq: number }
export interface PollResult { received: number; stored: number; linked: string[]; dropped: number }

/** The verified relay record of a linked device (its keys checked), or null. */
async function relayDevice(ctx: PeersCtx, id: string): Promise<RelayDevice | null> {
  const r = await relayCall(ctx, "GET", `/devices/${id}`);
  if (r.status !== 200) return null;
  return r.body.id === id && (await deviceKeysValid(r.body)) ? (r.body as RelayDevice) : null;
}

/** True when the ciphertext (base64) is not a string or holds more than INCOMING_MAX bytes of message. */
export const envelopeTooLarge = (ct: unknown): boolean => typeof ct !== "string" || ct.length > Math.ceil((INCOMING_MAX * 4) / 3) + 64;

const parse = (text: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null; // not JSON: not one of our messages
  }
};

type InboxCtx = PeersCtx & Pick<ChatCtx, "people">;

/**
 * A friend still pending who entered another code of the owner: a good one is his consent, so the "joined" answer is checked like a
 * stranger's. Only looked for while a code is open, and what is opened and is no such answer is not used. False: nothing was changed.
 */
async function joinsAgain(ctx: InboxCtx, db: Database, me: Identity, c: Contact, m: EarlyEnvelope, out: PollResult): Promise<boolean> {
  if (m.v === PEOPLE_VERSION || !hasOpenInvite(db)) return false;
  const msg = parse(await open(me, c.boxPub, m).catch(() => "")); // one that can't be opened is kept as it is
  if (msg?.k !== "joined" || refuseMeshJoin(db, m.from, msg.inviteId)) return false;
  const r = await acceptJoined(db, me.deviceId, m.from, c.boxPub, msg);
  if (!r.ok) return false;
  connected(ctx, db, m.from, msg.inviteId, out);
  return true;
}

/** `from` is a contact now: whoever introduced it is noted, and the owner hears of a friend. */
function connected(ctx: InboxCtx, db: Database, from: string, inviteId: unknown, out: PollResult): void {
  meshJoined(db, from, inviteId);
  out.linked.push(from);
  tellJoined(ctx, db);
}

const tellJoined = (ctx: InboxCtx, db: Database): void => {
  const people = ctx.people;
  if (people) announceJoined(db, (c, id) => people.joined(c, id));
};

/** Messages whose handling failed, with how often and when last. In memory: a restarted host simply tries again. */
const failed = new Map<string, { tries: number; at: number }>();

/**
 * Runs `handle` for one message, so that one that fails holds up no other. True when it is done with, handled or given up after TRIES;
 * false when it is to come again, which counts as a try only every RETRY_MS.
 */
async function attempt(ctx: InboxCtx, db: Database, me: Identity, m: EarlyEnvelope, out: PollResult): Promise<boolean> {
  const key = `${ctxDir(ctx)} ${m.from} ${m.id}`;
  const last = failed.get(key);
  if (last && Date.now() - last.at < RETRY_MS) return false;
  try {
    await handle(ctx, db, me, m, out);
  } catch (err) {
    if (ctx.signal?.aborted) return false; // the host stops: the next one takes it
    const tries = (last?.tries ?? 0) + 1;
    if (tries < TRIES) {
      failed.set(key, { tries, at: Date.now() });
      return false;
    }
    out.dropped++;
    ctx.log?.(`peers: gave up on a message from ${m.from} after ${TRIES} tries (${err instanceof Error ? err.name : "error"})`); // an error's text may hold some of the message
  }
  failed.delete(key);
  return true;
}

async function handle(ctx: InboxCtx, db: Database, me: Identity, m: EarlyEnvelope, out: PollResult): Promise<void> {
  if (envelopeTooLarge(m.ct)) return void out.dropped++; // never decrypted or stored
  const c = getContact(db, m.from);
  if (c?.blocked) return void out.dropped++;
  if (c?.state === "pending") { // it waits for the owner's Accept: kept sealed until then, nothing is shown or answered
    if (!(await joinsAgain(ctx, db, me, c, m, out)) && !keepEarly(db, m)) out.dropped++;
    return;
  }
  if (c) heardNow(db, c.deviceId);
  if (m.v === PEOPLE_VERSION && ctx.people) { // the private chat between people: never opened, stored, logged or routed here; it never throws
    if (!c) return void out.dropped++;
    return ctx.people.receive(c, m);
  }
  const boxPub = c?.boxPub ?? (await relayDevice(ctx, m.from))?.boxPub;
  if (!boxPub) return void out.dropped++;
  let plain: string;
  try {
    plain = await open(me, boxPub, m);
  } catch (err) {
    ctx.log?.(`peers: dropped a message: ${(err as Error).message}`);
    return void out.dropped++;
  }
  const msg = parse(plain);
  if (!msg) return void out.dropped++;
  if (msg.k === "joined") {
    if (c) return void out.dropped++; // already linked: a repeat
    if (await refuseCancelledJoin(ctx, db, m.from, msg.inviteId)) return void out.dropped++;
    if (refuseMeshJoin(db, m.from, msg.inviteId)) {
      ctx.log?.(`peers: refused link from ${m.from}: the invite was made for another of your devices`);
      await dropRelayLink(ctx, m.from, "a join with a mesh invite made for another device");
      return void out.dropped++;
    }
    const r = await acceptJoined(db, me.deviceId, m.from, boxPub, msg);
    if (r.ok) connected(ctx, db, m.from, msg.inviteId, out);
    else {
      ctx.log?.(`peers: refused link from ${m.from}: ${r.reason}`);
      out.dropped++;
    }
    return;
  }
  if (!c) return void out.dropped++; // an unproven device cannot talk to us
  if (isMeshKind(msg.k)) { // linking own devices: handled here and never stored; from anyone but an own device it is dropped
    if (!(await handleMesh(ctx, db, me, c, msg))) out.dropped++;
    return;
  }
  const how = takeIn(db, me.deviceId, { id: m.id, from: m.from, body: plain, at: m.at }, msg);
  if (how === "known") return;
  out.stored++;
  if (how === "refused") return; // only its id is there
  // Its file is checked and kept under peers/files (never opened for a manager), unless review turned the message away on arrival.
  const review = getReview(db, m.from, m.id)?.state;
  if (msg.k === "msg" && review !== "limited" && review !== "rejected") keepAttachment(msg.data, ctxDir(ctx));
}

/** Handles what a contact wrote while it was pending, once the owner accepted it. Asks the relay nothing. */
export async function receiveEarly(ctx: InboxCtx, db: Database): Promise<void> {
  tellJoined(ctx, db); // one that could not be written when he joined
  const me = await ensureIdentity(ctxDir(ctx));
  await deliverEarly(db, (m) => attempt(ctx, db, me, m, { received: 0, stored: 0, linked: [], dropped: 0 }));
}

/**
 * One inbox fetch (waiting up to `waitS` seconds for a message), every message handled, then acknowledged so the relay drops them.
 * A message that cannot be opened is acknowledged too, so it is not fetched again forever. One whose handling failed is not, and comes
 * again with the next fetch, until it is given up.
 */
export async function pollOnce(ctx: InboxCtx, db: Database, waitS = 0): Promise<PollResult> {
  const me = await ensureIdentity(ctxDir(ctx));
  const wait = Math.min(Math.max(waitS, 0), INBOX_WAIT_MAX_S);
  const { messages } = expectOk(await relayCall(ctx, "GET", `/inbox?wait=${wait}`, undefined, { waitS: wait }), "relay inbox") as { messages: Queued[] };
  const out: PollResult = { received: messages.length, stored: 0, linked: [], dropped: 0 };
  const early = async () => {
    try {
      await deliverEarly(db, (m) => attempt(ctx, db, me, m, out));
    } catch (err) {
      ctx.log?.(`peers: what was kept for later could not be read now (${err instanceof Error ? err.name : "error"})`); // the rows stay, the fetched messages go on
    }
  };
  await early(); // written before what was just fetched
  const done: number[] = [];
  for (const m of messages) {
    const linked = out.linked.length;
    if (await attempt(ctx, db, me, m, out)) done.push(m.seq);
    if (out.linked.length > linked) await early(); // a friend who was pending until now: what he wrote before comes before the rest
  }
  if (done.length) expectOk(await relayCall(ctx, "POST", "/ack", { seqs: done }), "relay ack");
  return out;
}

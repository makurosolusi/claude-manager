import type { Database } from "bun:sqlite";
import { getContact } from "./peers.contacts.ts";
import { open } from "./peers.crypto.ts";
import { deliverEarly, heardNow, keepEarly, type EarlyEnvelope } from "./peers.early.ts";
import { ensureIdentity } from "./peers.identity.ts";
import { acceptJoined } from "./peers.invite.ts";
import { deviceKeysValid, type RelayDevice } from "./peers.keys.ts";
import { recordMessage } from "./peers.db.ts";
import { keepAttachment } from "./peers.files.ts";
import { getReview } from "./peers.review.ts";
import { routeMessage } from "./peers.thread.ts";
import { INCOMING_MAX, type ChatCtx, type ChatMsg } from "./peers.chat.types.ts";
import { PEOPLE_VERSION } from "../people/people.types.ts";
import { dropRelayLink, refuseCancelledJoin } from "./peers.link.ts";
import { handleMesh, isMeshKind, meshJoined, refuseMeshJoin } from "./peers.mesh.ts";
import { ctxDir, expectOk, INBOX_WAIT_MAX_S, relayCall, type PeersCtx } from "./peers.relay.ts";
import type { Identity } from "./peers.types.ts";

// Receiving: fetch what the relay holds, drop what is not from a trusted, unblocked contact, open the rest.
// A message from a device that is not a contact is only read as an invite answer (see acceptJoined).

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

async function handle(ctx: InboxCtx, db: Database, me: Identity, m: EarlyEnvelope, out: PollResult): Promise<void> {
  if (envelopeTooLarge(m.ct)) return void out.dropped++; // never decrypted or stored
  const c = getContact(db, m.from);
  if (c?.blocked) return void out.dropped++;
  if (c?.state === "pending") { // it waits for the owner's Accept: kept sealed until then, nothing is opened, shown or answered
    if (!keepEarly(db, m)) out.dropped++;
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
    if (r.ok) {
      meshJoined(db, m.from, msg.inviteId);
      out.linked.push(m.from);
      if (r.contact.trust === "contact") ctx.people?.joined(r.contact);
    } else {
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
  if (!recordMessage(db, { id: m.id, thread: typeof msg.thread === "string" ? msg.thread : "", from: m.from, body: plain, at: m.at })) return;
  out.stored++;
  // Routed only when the id inside is the envelope's: the work it makes finds the stored message by that id.
  if (msg.id === m.id) routeMessage(db, me.deviceId, m.from, msg as unknown as ChatMsg);
  // Its file is checked and kept under peers/files (never opened for a manager), unless review turned the message away on arrival.
  const review = getReview(db, m.from, m.id)?.state;
  if (msg.k === "msg" && review !== "limited" && review !== "rejected") keepAttachment(msg.data, ctxDir(ctx));
}

/** Handles what a contact wrote while it was pending, once the owner accepted it. Asks the relay nothing. */
export async function receiveEarly(ctx: InboxCtx, db: Database): Promise<void> {
  const me = await ensureIdentity(ctxDir(ctx));
  await deliverEarly(db, (m) => handle(ctx, db, me, m, { received: 0, stored: 0, linked: [], dropped: 0 }));
}

/**
 * One inbox fetch (waiting up to `waitS` seconds for a message), every message handled, then acknowledged so the relay drops them.
 * A message that cannot be opened is acknowledged too, so it is not fetched again forever.
 */
export async function pollOnce(ctx: InboxCtx, db: Database, waitS = 0): Promise<PollResult> {
  const me = await ensureIdentity(ctxDir(ctx));
  const wait = Math.min(Math.max(waitS, 0), INBOX_WAIT_MAX_S);
  const { messages } = expectOk(await relayCall(ctx, "GET", `/inbox?wait=${wait}`, undefined, { waitS: wait }), "relay inbox") as { messages: Queued[] };
  const out: PollResult = { received: messages.length, stored: 0, linked: [], dropped: 0 };
  await deliverEarly(db, (m) => handle(ctx, db, me, m, out)); // written before what was just fetched
  for (const m of messages) await handle(ctx, db, me, m, out);
  if (messages.length) expectOk(await relayCall(ctx, "POST", "/ack", { seqs: messages.map((m) => m.seq) }), "relay ack");
  return out;
}

import type { Database } from "bun:sqlite";
import { deleteContact, findContact, getContact, markUnlinked, saveContact, setBlocked, type Contact } from "./peers.contacts.ts";
import { deviceKeysValid, type RelayDevice } from "./peers.keys.ts";
import { expectOk, relayCall, RelayError, type PeersCtx } from "./peers.relay.ts";

// Block, unblock, unlink and the refresh of what the relay knows about linked devices. The local change always happens first
// and holds on its own (a blocked or unlinked device is ignored here); the relay is told so it stops queueing for us too.

/** "done": the relay was told; "local-only": it could not be reached or has no relay (the local change stands). */
export type RelayStep = "done" | "local-only";

async function tellRelay(ctx: PeersCtx, method: string, path: string, okStatuses: number[]): Promise<RelayStep> {
  try {
    const r = await relayCall(ctx, method, path);
    if (okStatuses.includes(r.status)) return "done";
    expectOk(r, `relay ${method} ${path}`);
    return "done";
  } catch (err) {
    if (err instanceof RelayError && err.kind !== "refused") return "local-only";
    throw err;
  }
}

/** Stops delivery from a linked device, here and on the relay. */
export async function blockDevice(ctx: PeersCtx, db: Database, text: string): Promise<{ contact: Contact; relay: RelayStep }> {
  const c = findContact(db, text);
  setBlocked(db, c.deviceId, true);
  return { contact: { ...c, blocked: true }, relay: await tellRelay(ctx, "POST", `/blocks/${c.deviceId}`, [200]) };
}

export async function unblockDevice(ctx: PeersCtx, db: Database, text: string): Promise<{ contact: Contact; relay: RelayStep }> {
  const c = findContact(db, text);
  setBlocked(db, c.deviceId, false);
  return { contact: { ...c, blocked: false }, relay: await tellRelay(ctx, "DELETE", `/blocks/${c.deviceId}`, [200, 404]) };
}

/** Removes the link on the relay and forgets the device here, with anything still waiting to be sent to it. */
export async function unlinkDevice(ctx: PeersCtx, db: Database, text: string): Promise<{ contact: Contact; relay: RelayStep }> {
  const c = findContact(db, text);
  const relay = await tellRelay(ctx, "DELETE", `/links/${c.deviceId}`, [200, 404]);
  deleteContact(db, c.deviceId);
  markUnlinked(db, c.deviceId);
  return { contact: c, relay };
}

/**
 * Refreshes names, presence and (verified) encryption keys of the contacts from the relay's link list. A device the relay lists
 * that is not a contact is ignored: only an invite proof makes a contact. Returns the contacts that are online-listed.
 */
export async function syncLinks(ctx: PeersCtx, db: Database): Promise<number> {
  const list = expectOk(await relayCall(ctx, "GET", "/links"), "relay links").links as (RelayDevice & { blocked?: boolean })[];
  let seen = 0;
  for (const d of list) {
    const c = getContact(db, d.id);
    if (!c || d.signPub !== c.signPub) continue; // not a contact, or the signing key differs from the pinned one
    seen++;
    if (d.boxPub !== c.boxPub && !(await deviceKeysValid(d))) continue; // a changed box key is accepted only with the device's own signature on it
    saveContact(db, { ...c, name: d.name || c.name, boxPub: d.boxPub, lastSeen: d.lastSeen ?? null });
  }
  return seen;
}

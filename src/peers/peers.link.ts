import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { deleteContact, findContact, getContact, listContacts, markUnlinked, saveContact, setBlocked, setPerms, type Contact } from "./peers.contacts.ts";
import { forgetSync } from "./peers.directory.ts";
import { clearUnheard, forgetEarly } from "./peers.early.ts";
import type { Perms } from "./peers.perms.ts";
import { deviceKeysValid, type RelayDevice } from "./peers.keys.ts";
import { expectOk, relayCall, RelayError, type PeersCtx } from "./peers.relay.ts";
import { cutOffDevice } from "./peers.review.ts";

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
  cutOffDevice(db, c.deviceId);
  forgetEarly(db, c.deviceId);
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
  forgetSync(db, c.deviceId);
  markUnlinked(db, c.deviceId);
  cutOffDevice(db, c.deviceId);
  forgetEarly(db, c.deviceId);
  clearUnheard(db, c.deviceId);
  return { contact: c, relay };
}

/** Changes what `text`'s device may do: the fields given replace the stored ones, the others stay. Returns the contact with its new grants. */
export function allowDevice(db: Database, text: string, grant: Perms): Contact {
  const c = findContact(db, text);
  const perms: Perms = { ...c.perms, ...grant };
  setPerms(db, c.deviceId, perms);
  return { ...c, perms };
}

export const CANCELLED_PREFIX = "cancelled-invite:";
const cancelledKey = (inviteId: string): string => `${CANCELLED_PREFIX}${inviteId}`;

/**
 * Accepts a friend still pending from version 3.31.1 or older (joining connects at once now): their grants apply, and the host takes in what
 * they wrote so far (peers.early.ts). Declining is `unlinkDevice`.
 */
export function acceptDevice(db: Database, text: string): Contact {
  const c = findContact(db, text);
  // Guarded: a decline (unlink) in another process may have removed the contact since it was read; never re-create it.
  const r = db.query("UPDATE contacts SET state = 'active' WHERE device_id = ? AND state = 'pending'").run(c.deviceId);
  if (r.changes === 0) throw new CliError(`${c.name} is not waiting for an answer`, 1, "conflict");
  return { ...c, state: "active" };
}

/** Deletes an unused invite here. It is remembered by id so a friend who joins with it later is unlinked, not made a contact. */
export function cancelInvite(db: Database, inviteId: string): void {
  const r = db.query("DELETE FROM invites WHERE id = ? AND used_at IS NULL").run(inviteId);
  if (r.changes === 0) throw new CliError("no open invite with this id", 1, "not_found");
  db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(cancelledKey(inviteId), String(Date.now())); // the time lets pruneChat drop the mark once the invite could no longer be joined
}

/** True (after removing the relay link the join created) when `inviteId` was cancelled here. */
export async function refuseCancelledJoin(ctx: PeersCtx, db: Database, from: string, inviteId: unknown): Promise<boolean> {
  if (typeof inviteId !== "string" || db.query("SELECT 1 FROM meta WHERE key = ?").get(cancelledKey(inviteId)) === null) return false;
  await dropRelayLink(ctx, from, "a cancelled invite");
  markUnlinked(db, from);
  return true;
}

/** Removes the relay link a refused join made (`why` names the refusal in the log). Never throws. */
export async function dropRelayLink(ctx: PeersCtx, from: string, why: string): Promise<void> {
  try {
    await tellRelay(ctx, "DELETE", `/links/${from}`, [200, 404]);
  } catch (err) {
    // The device is refused here either way (no contact); a refusing relay must not leave the batch unacknowledged.
    ctx.log?.(`peers: could not remove the relay link of ${from} after ${why}: ${(err as Error).message}`);
  }
}

/**
 * Refreshes names, presence and (verified) encryption keys of the contacts from the relay's link list. A device the relay lists
 * that is not a contact is ignored: only an invite proof makes a contact. Returns the contacts that are online-listed.
 */
export async function syncLinks(ctx: PeersCtx, db: Database): Promise<number> {
  const before = listContacts(db); // one linked while the relay answers is not in its list yet
  const list = expectOk(await relayCall(ctx, "GET", "/links"), "relay links").links as (RelayDevice & { blocked?: boolean })[];
  let seen = 0;
  for (const d of list) {
    const c = getContact(db, d.id);
    if (!c || d.signPub !== c.signPub) continue; // not a contact, or the signing key differs from the pinned one
    seen++;
    if (d.boxPub !== c.boxPub && !(await deviceKeysValid(d))) continue; // a changed box key is accepted only with the device's own signature on it
    saveContact(db, { ...c, name: d.name || c.name, boxPub: d.boxPub, lastSeen: d.lastSeen ?? null });
  }
  // The other side removed the link before it ever answered: what waits for it goes out now, so the relay's "not-linked" is shown.
  for (const c of before) if (!list.some((d) => d.id === c.deviceId)) clearUnheard(db, c.deviceId);
  return seen;
}

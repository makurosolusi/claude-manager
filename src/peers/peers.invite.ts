import type { Database } from "bun:sqlite";
import { userInfo } from "node:os";
import { CliError } from "../cli.error.ts";
import { getContact, saveContact, type Contact } from "./peers.contacts.ts";
import { newMessageId } from "../people/people.crypto.ts";
import { deviceIdOf, sign, verify } from "./peers.crypto.ts";
import { forgetSync } from "./peers.directory.ts";
import { clearUnheard, markUnheard } from "./peers.early.ts";
import { cleanDeviceName, ensureIdentity } from "./peers.identity.ts";
import { acceptProof, joinedText, LINK_PREFIX, newInviteId, newSecret, openCard, parseLink, sealCard, secretHash } from "./peers.invite.crypto.ts";
import { boxBinding, deviceKeysValid, type RelayDevice } from "./peers.keys.ts";
import { ctxDir, expectOk, relayCall, type PeersCtx } from "./peers.relay.ts";
import { sendTo } from "./peers.send.ts";
import type { Trust } from "./peers.types.ts";

// Linking two devices. The relay can forge an "accept", so the inviter trusts a device only after the joiner proved, inside a
// card sealed with the invite secret (which the relay never sees), that it knows that secret and owns the keys it announced.

export const INVITE_TTL_MS = 24 * 3600 * 1000;
const osUser = (): string => {
  try { return userInfo().username; } catch { return process.env.USER ?? ""; } // no passwd entry in a container: the name is only a hint in the card
};
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Opens an invite on the relay; returns the link to give to the other device and when it ends. */
export async function createInvite(ctx: PeersCtx, db: Database, trust: Trust = "contact"): Promise<{ link: string; expiresAt: number }> {
  const me = await ensureIdentity(ctxDir(ctx));
  const id = newInviteId();
  const secret = newSecret();
  const card = await sealCard(secret, me.deviceId, `invite|${me.deviceId}`, { v: 1, inviteId: id, name: me.name, user: osUser(), trust });
  const body = expectOk(await relayCall(ctx, "POST", "/invites", { secretHash: secretHash(secret), card }), "relay invite");
  const expiresAt = Number(body.expiresAt) || Date.now() + INVITE_TTL_MS;
  db.query("INSERT INTO invites (id, secret, trust, expires_at) VALUES (?, ?, ?, ?)").run(id, secret, trust, expiresAt);
  return { link: `${LINK_PREFIX}${me.deviceId}-${secret}`, expiresAt };
}

/** The invites still open here (unused, not expired), newest first. The secret stays in the db. */
export const listOpenInvites = (db: Database): { id: string; trust: Trust; expiresAt: number }[] =>
  (db.query("SELECT id, trust, expires_at FROM invites WHERE used_at IS NULL AND expires_at > ? ORDER BY expires_at DESC").all(Date.now()) as { id: string; trust: Trust; expires_at: number }[])
    .map((r) => ({ id: r.id, trust: r.trust, expiresAt: r.expires_at }));

/** Whom invite `id` was made for, also once it is over; null when there is none. */
export const inviteTrust = (db: Database, id: string): Trust | null => (db.query("SELECT trust FROM invites WHERE id = ?").get(id) as { trust: Trust } | null)?.trust ?? null;

/** True while this device has an unused, unexpired invite out (the host then polls for the joiner's answer). */
export const hasOpenInvite = (db: Database): boolean =>
  db.query("SELECT 1 FROM invites WHERE used_at IS NULL AND expires_at > ?").get(Date.now()) !== null;

/**
 * Accepts a link: asks the relay to link, checks the inviter's keys against the id in the link (the relay cannot swap them),
 * opens its card, remembers it, and sends back the sealed proof. The inviter becomes a contact here at once. "mine" comes
 * only from `opts.mine` (the owner's `--mine` on this join, or the node auto-link, which checked the inviter id): never
 * from the card, which the inviter's side writes and a stranger's link could fill with anything.
 * `opts.via`: the own device that introduced the inviter (peers.mesh.ts).
 */
export async function joinLink(ctx: PeersCtx, db: Database, text: string, opts: { mine?: boolean; via?: string } = {}): Promise<Contact> {
  const link = parseLink(text);
  if (!link) throw new CliError("not an invite link: expected cm-link:XXXXXXXXXXXXXXXX-XXXXXXXXXXXXXXXX");
  const me = await ensureIdentity(ctxDir(ctx));
  if (link.inviter === me.deviceId) throw new CliError("this link was made on this device");
  const r = await relayCall(ctx, "POST", "/invites/accept", { inviter: link.inviter, proof: acceptProof(link.secret, link.inviter, me.deviceId) });
  if (r.status === 404 || r.status === 429) throw new CliError(r.status === 404 ? "this invite is not valid: it was used, it expired, or the link is wrong" : "too many wrong attempts, try again later", 1, r.status === 404 ? "not_found" : "conflict");
  const dev = expectOk(r, "relay accept").device as RelayDevice;
  if (dev?.id !== link.inviter || !(await deviceKeysValid(dev))) throw new CliError("the relay returned keys that do not belong to the device in the link: refusing (the relay may be tampering)", 1, "conflict");
  let card: Record<string, unknown>;
  try {
    card = await openCard(link.secret, link.inviter, `invite|${link.inviter}`, str(expectOk(r, "relay accept").card));
  } catch (err) {
    throw new CliError(`the invite card could not be opened with this link's secret: ${(err as Error).message}`, 1, "conflict");
  }
  const trust: Trust = opts.mine === true ? "mine" : "contact";
  const inviteId = str(card.inviteId);
  saveContact(db, { deviceId: dev.id, name: str(card.name) || dev.name, signPub: dev.signPub, boxPub: dev.boxPub, trust, via: opts.via ?? null });
  markUnheard(db, dev.id);
  forgetSync(db, dev.id); // joined again: its managers are asked for now, and the answer ends the mark
  const answer = await sealCard(link.secret, link.inviter, `joined|${inviteId}|${link.inviter}|${me.deviceId}`, {
    v: 1, inviteId, inviter: link.inviter, joiner: me.deviceId, signPub: me.signPub, boxPub: me.boxPub,
    boxSig: await sign(me, boxBinding(me.deviceId, me.boxPub)), name: me.name, user: osUser(), sig: await sign(me, joinedText(inviteId, link.inviter, me.deviceId)),
  });
  await sendTo(ctx, db, dev.id, JSON.stringify({ v: 1, k: "joined", inviteId, card: answer }));
  return { deviceId: dev.id, name: cleanDeviceName(str(card.name) || dev.name) || dev.id.slice(0, 8), signPub: dev.signPub, boxPub: dev.boxPub, trust, blocked: false, lastSeen: null, state: "active", perms: null, via: opts.via ?? null };
}

/**
 * The inviter's side: a "joined" message arrived from `from` (opened with `fromBoxPub`, the key the relay gave). The device
 * becomes a contact only when its card opens with an open invite's secret and every field and signature in it holds. It is active at
 * once: the owner made the code, it works once and ends in 24 hours, so giving it away was the consent. The caller handles blocked devices.
 * Returns the contact, or the reason it was refused.
 */
export async function acceptJoined(db: Database, myId: string, from: string, fromBoxPub: string, msg: Record<string, unknown>): Promise<{ ok: true; contact: Contact } | { ok: false; reason: string }> {
  const inv = db.query("SELECT id, secret, trust, expires_at, used_at FROM invites WHERE id = ?").get(str(msg.inviteId)) as { id: string; secret: string; trust: Trust; expires_at: number; used_at: number | null } | null;
  if (!inv || inv.used_at !== null || inv.expires_at <= Date.now()) return { ok: false, reason: "no open invite for this answer" };
  let c: Record<string, unknown>;
  try {
    c = await openCard(inv.secret, myId, `joined|${inv.id}|${myId}|${from}`, str(msg.card));
  } catch {
    return { ok: false, reason: "the answer was not sealed with the invite secret (forged accept)" };
  }
  const dev: RelayDevice = { id: str(c.joiner), name: str(c.name), signPub: str(c.signPub), boxPub: str(c.boxPub), boxSig: str(c.boxSig) };
  if (c.inviteId !== inv.id || c.inviter !== myId || dev.id !== from || dev.boxPub !== fromBoxPub) return { ok: false, reason: "the answer names other devices than the message came from" };
  if ((await deviceIdOf(dev.signPub)) !== dev.id || !(await verify(dev.signPub, joinedText(inv.id, myId, dev.id), str(c.sig)))) return { ok: false, reason: "the joiner's signature does not verify" };
  if (!(await deviceKeysValid(dev))) return { ok: false, reason: "the joiner's keys do not verify" };
  const contact: Contact = { deviceId: dev.id, name: cleanDeviceName(dev.name) || dev.id.slice(0, 8), signPub: dev.signPub, boxPub: dev.boxPub, trust: inv.trust, blocked: false, lastSeen: null, state: "active", perms: null, via: null };
  const used = db.transaction(() => {
    if (!db.query("UPDATE invites SET used_at = ? WHERE id = ? AND used_at IS NULL").run(Date.now(), inv.id).changes) return false;
    saveContact(db, contact);
    clearUnheard(db, contact.deviceId); // left from an earlier link the other way round
    if (contact.trust === "contact") db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(`${JOINED_PREFIX}${contact.deviceId}`, newMessageId());
    return true;
  }).immediate();
  return used ? { ok: true, contact } : { ok: false, reason: "no open invite for this answer" };
}

/**
 * Stored together with a new friend and removed once the owner's chat has the row that says so: a write that fails, or a host that ends
 * in between, must not leave a contact he never heard of. The value is that row's id, so it is written once.
 */
const JOINED_PREFIX = "joined:";

/** Hands every new friend the owner has not heard of to `say`; one it answers false for is tried again next time. */
export function announceJoined(db: Database, say: (c: Contact, id: string) => boolean): void {
  for (const { key, value } of db.query("SELECT key, value FROM meta WHERE key >= ? AND key < ?").all(JOINED_PREFIX, `${JOINED_PREFIX}~`) as { key: string; value: string }[]) {
    const c = getContact(db, key.slice(JOINED_PREFIX.length));
    if (c && !c.blocked && !say(c, value)) continue;
    db.query("DELETE FROM meta WHERE key = ? AND value = ?").run(key, value);
  }
}

import type { Database } from "bun:sqlite";
import { getContact, listContacts, wasUnlinked, type Contact } from "./peers.contacts.ts";
import { sign, verify } from "./peers.crypto.ts";
import { ensureIdentity } from "./peers.identity.ts";
import { createInvite, joinLink } from "./peers.invite.ts";
import { parseLink } from "./peers.invite.crypto.ts";
import { ctxDir, type PeersCtx } from "./peers.relay.ts";
import { sendTo } from "./peers.send.ts";
import type { Identity } from "./peers.types.ts";

// The owner's own devices link to each other through a device they share, with no ssh. At each sync every own device sends its
// other own devices a signed `roster` (the ids of its own devices). A device that sees an own device X it is not linked to acts
// only when its id is the smaller of the pair: it makes a "mine" invite bound to X and sends `intro{for:X, link}` to the device
// that told it about X, which forwards it to X. X joins only when the forwarder is its own device, the link's inviter is the one
// the forwarder named, and the owner never unlinked that inviter. Friends and pending devices can send neither and get nothing back.
// No message is ever answered with a roster, so nothing loops; each pair has at most one open mesh invite and one forward.

/** Ids a roster may carry; more is not one owner's devices, and caps the work one roster can cause. */
export const ROSTER_MAX = 64;
/** A device asked to join by an intro tries that inviter again no sooner than this (a forwarder cannot make it spin). */
export const JOIN_GAP_MS = 10 * 60_000;
/** A roster is read only when its time is this close to ours (clocks drift; an old roster replayed by the relay is refused). */
export const ROSTER_SKEW_MS = 15 * 60_000;
const DEVICE_ID = /^[0-9A-HJKMNP-TV-Z]{16}$/;

/** Inviter side, one per target X: the open mesh invite bound to X and the device it was sent through. */
const inviteKey = (x: string): string => `mesh:${x}`;
/** Forwarder side, one per (inviter, target): when this forward may be repeated. */
const forwardKey = (from: string, x: string): string => `mesh-fwd:${from}:${x}`;
/** Target side, one per inviter: when an intro from it may be tried again. */
const joinKey = (inviter: string): string => `mesh-join:${inviter}`;
/** Receiver side, one per own device: the time of the last roster read from it. */
const rosterKey = (from: string): string => `mesh-roster:${from}`;

interface MeshInvite { invite: string; for: string; via: string; until: number }

const isOwn = (c: Contact | null): c is Contact => c !== null && c.trust === "mine" && c.state === "active" && !c.blocked;
const rosterText = (from: string, to: string, at: number, ids: string[]): string => `v1|roster|${from}|${to}|${at}|${ids.join(",")}`;
const setMeta = (db: Database, key: string, value: string): void => void db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
const hasMeta = (db: Database, key: string): boolean => db.query("SELECT 1 FROM meta WHERE key = ?").get(key) !== null;
const metaUntil =(db: Database, key: string): number => Number((db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null)?.value ?? 0);

function meshInvites(db: Database): MeshInvite[] {
  const rows = db.query("SELECT value FROM meta WHERE key LIKE 'mesh:%'").all() as { value: string }[];
  return rows.map((r) => JSON.parse(r.value) as MeshInvite);
}

/** Drops stale mesh state: expired mesh invites (their unused invite row too), forwards and join gaps past their time. */
export function expireMesh(db: Database, now = Date.now()): void {
  for (const m of meshInvites(db)) {
    if (m.until > now) continue;
    db.query("DELETE FROM invites WHERE id = ? AND used_at IS NULL").run(m.invite);
    db.query("DELETE FROM meta WHERE key = ?").run(inviteKey(m.for));
  }
  db.query("DELETE FROM meta WHERE (key LIKE 'mesh-fwd:%' OR key LIKE 'mesh-join:%') AND CAST(value AS INTEGER) <= ?").run(now);
}

/** Sends each own device a signed roster of this device's other own devices. Returns how many went out; a failure is logged, never thrown. */
export async function sendRosters(ctx: PeersCtx, db: Database): Promise<number> {
  expireMesh(db);
  const me = await ensureIdentity(ctxDir(ctx));
  const own = listContacts(db).filter(isOwn);
  let sent = 0;
  for (const c of own) {
    const ids = own.filter((o) => o.deviceId !== c.deviceId).map((o) => o.deviceId).slice(0, ROSTER_MAX);
    if (!ids.length) continue;
    const at = Date.now();
    try {
      await sendTo(ctx, db, c.deviceId, JSON.stringify({ v: 1, k: "roster", at, ids, sig: await sign(me, rosterText(me.deviceId, c.deviceId, at, ids)) }));
      sent++;
    } catch (err) {
      ctx.log?.(`peers: could not send the device list to ${c.name}: ${(err as Error).message}`);
    }
  }
  return sent;
}

/** A roster from own device `from`: for each own device it names that is not linked here, the smaller id of the pair invites. */
async function onRoster(ctx: PeersCtx, db: Database, me: Identity, from: Contact, msg: Record<string, unknown>): Promise<void> {
  const ids = msg.ids;
  if (!Array.isArray(ids) || ids.length > ROSTER_MAX || !ids.every((x) => typeof x === "string" && DEVICE_ID.test(x))) return;
  const at = Number(msg.at);
  if (!Number.isSafeInteger(at) || typeof msg.sig !== "string" || !(await verify(from.signPub, rosterText(from.deviceId, me.deviceId, at, ids as string[]), msg.sig))) return;
  // A replayed roster (an old one, or one already read) is not read again: fresh within ROSTER_SKEW_MS, and newer than the last.
  if (Math.abs(Date.now() - at) > ROSTER_SKEW_MS || at <= metaUntil(db, rosterKey(from.deviceId))) return;
  setMeta(db, rosterKey(from.deviceId), String(at));
  expireMesh(db);
  for (const x of ids as string[]) {
    if (x === me.deviceId || x === from.deviceId || me.deviceId > x) continue; // the larger id of a pair waits for the smaller one's invite
    if (getContact(db, x) || wasUnlinked(db, x) || hasMeta(db, inviteKey(x))) continue; // linked (any trust), unlinked by the owner, or invited already
    try {
      const { link, expiresAt } = await createInvite(ctx, db, "mine");
      const invite = (db.query("SELECT id FROM invites WHERE secret = ?").get(parseLink(link)!.secret) as { id: string }).id;
      setMeta(db, inviteKey(x), JSON.stringify({ invite, for: x, via: from.deviceId, until: expiresAt } satisfies MeshInvite));
      await sendTo(ctx, db, from.deviceId, JSON.stringify({ v: 1, k: "intro", for: x, link }));
    } catch (err) {
      ctx.log?.(`peers: could not invite your device ${x} through ${from.name}: ${(err as Error).message}`); // the next id is still tried
    }
  }
}

/** An intro from own device `from`: forwarded when it is for another own device, joined when it is for this one. */
async function onIntro(ctx: PeersCtx, db: Database, me: Identity, from: Contact, msg: Record<string, unknown>): Promise<void> {
  const link = typeof msg.link === "string" ? parseLink(msg.link) : null;
  if (!link || typeof msg.for !== "string") return;
  if (msg.for !== me.deviceId) {
    // Forwarder: only the inviter's own intro, only to an own device, once per pair while it may still be joined.
    const target = getContact(db, msg.for);
    if (!isOwn(target) || target.deviceId === from.deviceId || link.inviter !== from.deviceId) return;
    if (metaUntil(db, forwardKey(from.deviceId, target.deviceId)) > Date.now()) return;
    setMeta(db, forwardKey(from.deviceId, target.deviceId), String(Date.now() + JOIN_GAP_MS));
    await sendTo(ctx, db, target.deviceId, JSON.stringify({ v: 1, k: "intro", for: target.deviceId, inviter: from.deviceId, link: msg.link }));
    return;
  }
  // Target: the forwarder named the inviter, and the link is that inviter's own; never an inviter already known here in any trust.
  const inviter = msg.inviter;
  if (typeof inviter !== "string" || link.inviter !== inviter || inviter === from.deviceId || inviter === me.deviceId) return;
  if (getContact(db, inviter) || wasUnlinked(db, inviter) || metaUntil(db, joinKey(inviter)) > Date.now()) return;
  setMeta(db, joinKey(inviter), String(Date.now() + JOIN_GAP_MS));
  await joinLink(ctx, db, msg.link as string, { mine: true, via: from.deviceId });
}

/**
 * Handles a roster or an intro from a linked contact. Only the owner's own active devices are heard; anything else is false
 * (the caller drops it) and nothing is sent back. A failure is logged, never thrown, so the inbox batch is still acknowledged.
 */
export async function handleMesh(ctx: PeersCtx, db: Database, me: Identity, from: Contact, msg: Record<string, unknown>): Promise<boolean> {
  if (!isOwn(from)) return false;
  try {
    if (msg.k === "roster") await onRoster(ctx, db, me, from, msg);
    else await onIntro(ctx, db, me, from, msg);
  } catch (err) {
    ctx.log?.(`peers: linking your devices through ${from.name} failed: ${(err as Error).message}`);
  }
  return true;
}

/** True for a mesh message kind (handled before any message is stored). */
export const isMeshKind = (k: unknown): boolean => k === "roster" || k === "intro";

/** The mesh invite `inviteId` belongs to, or null for any other invite. */
const meshInviteOf = (db: Database, inviteId: unknown): MeshInvite | null => meshInvites(db).find((m) => m.invite === inviteId) ?? null;

/** True when `inviteId` is a mesh invite bound to another device than `from`: a forwarded link must not admit a stranger as "mine". */
export const refuseMeshJoin = (db: Database, from: string, inviteId: unknown): boolean => {
  const m = meshInviteOf(db, inviteId);
  return m !== null && m.for !== from;
};

/** After a mesh invite was joined: the new contact remembers who introduced it, and the pair's mesh state is cleared. */
export function meshJoined(db: Database, from: string, inviteId: unknown): void {
  const m = meshInviteOf(db, inviteId);
  if (!m) return;
  db.query("UPDATE contacts SET via = ? WHERE device_id = ?").run(m.via, from);
  db.query("DELETE FROM meta WHERE key = ?").run(inviteKey(m.for));
}

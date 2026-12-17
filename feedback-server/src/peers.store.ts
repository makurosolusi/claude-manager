import type { Database } from "bun:sqlite";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getDevice, type PeerDevice } from "./peers.auth.ts";
import { deleteMessages } from "./peers.totals.ts";

// Links, blocks and invites of the peer relay. A link is one row with the two device ids in sorted order.

const pair = (x: string, y: string): [string, string] => (x < y ? [x, y] : [y, x]);

export function areLinked(db: Database, x: string, y: string): boolean {
  const [a, b] = pair(x, y);
  return db.query("SELECT 1 FROM peer_link WHERE a = ? AND b = ?").get(a, b) !== null;
}

export interface LinkedDevice extends PeerDevice { linkedAt: number; blocked: boolean }

/** The devices linked to `me`, with presence (`lastSeen`) and whether `me` blocked them: this is the only directory there is. */
export function listLinks(db: Database, me: string): LinkedDevice[] {
  const rows = db.query(`SELECT d.id, d.sign_pub, d.box_pub, d.box_sig, d.name, d.created_at, d.last_seen, l.created_at AS linked_at,
      EXISTS (SELECT 1 FROM peer_block k WHERE k.blocker = ?1 AND k.blocked = d.id) AS blocked
    FROM peer_link l JOIN peer_device d ON d.id = CASE WHEN l.a = ?1 THEN l.b ELSE l.a END
    WHERE l.a = ?1 OR l.b = ?1 ORDER BY d.name, d.id`).all(me) as
    { id: string; sign_pub: string; box_pub: string; box_sig: string; name: string; created_at: number; last_seen: number; linked_at: number; blocked: number }[];
  return rows.map((r) => ({ id: r.id, signPub: r.sign_pub, boxPub: r.box_pub, boxSig: r.box_sig, name: r.name, createdAt: r.created_at, lastSeen: r.last_seen, linkedAt: r.linked_at, blocked: r.blocked === 1 }));
}

export function addLink(db: Database, x: string, y: string, now = Date.now()): void {
  const [a, b] = pair(x, y);
  db.query("INSERT OR IGNORE INTO peer_link (a, b, created_at) VALUES (?,?,?)").run(a, b, now);
}

/** Removes the link and every queued message between the two devices; false when they were not linked. */
export function removeLink(db: Database, x: string, y: string): boolean {
  const [a, b] = pair(x, y);
  return db.transaction(() => {
    const gone = db.query("DELETE FROM peer_link WHERE a = ? AND b = ?").run(a, b).changes > 0;
    deleteMessages(db, "(sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?)", x, y, y, x);
    return gone;
  })();
}

/** True when `blocker` blocked `blocked`. */
export const isBlocked = (db: Database, blocker: string, blocked: string): boolean =>
  db.query("SELECT 1 FROM peer_block WHERE blocker = ? AND blocked = ?").get(blocker, blocked) !== null;

/** Blocks `blocked` for `blocker` and drops what that device already queued for `blocker`; false when `blocker` already holds `max` blocks. */
export function addBlock(db: Database, blocker: string, blocked: string, max: number, now = Date.now()): boolean {
  return db.transaction(() => {
    const have = (db.query("SELECT COUNT(*) AS n FROM peer_block WHERE blocker = ?").get(blocker) as { n: number }).n;
    if (have >= max && !isBlocked(db, blocker, blocked)) return false;
    db.query("INSERT OR IGNORE INTO peer_block (blocker, blocked, created_at) VALUES (?,?,?)").run(blocker, blocked, now);
    deleteMessages(db, "sender = ? AND recipient = ?", blocked, blocker);
    return true;
  })();
}

export const removeBlock = (db: Database, blocker: string, blocked: string): boolean =>
  db.query("DELETE FROM peer_block WHERE blocker = ? AND blocked = ?").run(blocker, blocked).changes > 0;

/** One page of the ids `blocker` blocked, in id order, after the id `after` (empty string for the first page). */
export const listBlocks = (db: Database, blocker: string, after: string, limit: number): string[] =>
  (db.query("SELECT blocked FROM peer_block WHERE blocker = ? AND blocked > ? ORDER BY blocked LIMIT ?").all(blocker, after, limit) as { blocked: string }[]).map((r) => r.blocked);

/** Open (unexpired) invites of a device, after dropping its expired ones. */
export function openInvites(db: Database, device: string, now = Date.now()): number {
  db.query("DELETE FROM peer_invite WHERE expires_at <= ?").run(now);
  return (db.query("SELECT COUNT(*) AS n FROM peer_invite WHERE device = ?").get(device) as { n: number }).n;
}

/** Stores an invite under the inviter's own id (keys are per device, so another device can never overwrite it). The raw secret never reaches the relay; `secretHash` is its verifier. */
export function addInvite(db: Database, device: string, secretHash: string, card: string, expiresAt: number): void {
  db.query("INSERT OR REPLACE INTO peer_invite (secret_hash, device, card, expires_at) VALUES (?,?,?,?)").run(secretHash, device, card, expiresAt);
}

/** The text the joiner's proof covers: HMAC-SHA256 (hex), keyed by the invite's secretHash text, over this. */
export const inviteProofText = (inviter: string, acceptor: string): string => `v1|accept|${inviter}|${acceptor}`;

/**
 * Uses up an invite: finds the open invite of `inviter` whose verifier matches the joiner's `proof`, links the acceptor to
 * the inviter and returns the inviter and the sealed card; null when no open invite matches. The proof is bound to both device ids.
 */
export function consumeInvite(db: Database, inviter: string, proof: string, acceptor: string, now = Date.now()): { device: PeerDevice; card: string } | null {
  return db.transaction(() => {
    const device = getDevice(db, inviter);
    const rows = db.query("SELECT secret_hash, card FROM peer_invite WHERE device = ? AND expires_at > ?").all(inviter, now) as { secret_hash: string; card: string }[];
    const want = Buffer.from(proof, "hex");
    const row = device && want.length === 32 ? rows.find((r) => timingSafeEqual(createHmac("sha256", r.secret_hash).update(inviteProofText(inviter, acceptor)).digest(), want)) : undefined;
    if (!device || !row) return null;
    db.query("DELETE FROM peer_invite WHERE device = ? AND secret_hash = ?").run(inviter, row.secret_hash);
    addLink(db, inviter, acceptor, now);
    return { device, card: row.card };
  })();
}

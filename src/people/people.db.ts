import { Database } from "bun:sqlite";
import { chmodSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { ensureDir } from "../host/vault.files.ts";
import { newPrekey, type OwnPre } from "./people.crypto.ts";
import { inodeOf, settleLayout } from "./people.schema.ts";
import { OPK_COUNT, OPK_RESTOCK_BELOW, OWN_CAPS, SPK_KEEP_MS, SPK_RENEW_MS, type Hello, type Pre } from "./people.types.ts";

// The people chat's own database, <app dir>/people-chat/chat.db (folder 0700, file 0600), and the one-time keys in it.
// Deleted rows are zeroed (secure_delete) and the rollback journal is deleted after every commit. Not WAL: its file keeps old pages,
// so a deleted one-time private key would stay readable in it. Not promised: about 1 in 500 deleted keys stays readable in the file
// when SQLite moves rows between pages, until later writes or the daily `compactDb` remove it; and the blocks of a deleted
// journal, an SSD's spare blocks, a snapshot or a Time Machine copy can hold old content for long. Kept messages are plain text here
// (FileVault's job).

const BUSY_MS = 5000;
const DAY_MS = 86_400_000;
/** An own one-time key is offered this long; a deleted-too-early key would lose a message on its way. */
const OPK_OFFER_MS = 30 * DAY_MS;
/** The relay keeps a message this long (feedback-server/src/peers.config.ts messageTtlMs). */
const RELAY_KEEP_MS = 14 * DAY_MS;
/** A contact's keys are used this long after their hello: a message sealed on the last day still finds its private key. */
export const PEER_KEYS_FRESH_MS = SPK_KEEP_MS - RELAY_KEEP_MS;
/** A hello from further ahead is refused: accepting it would lock out every later one. */
export const HELLO_AHEAD_MAX_MS = DAY_MS;
const HELLO_REPEAT_MS = DAY_MS;
/** An owed hello waits this long after the last one (two first hellos that cross each other are not both "missing"), then 4 times longer after each repeat. */
export const HELLO_GAP_MS = 60_000;
/** Owed hellos per contact and day: a relay that holds ours back can't make us send without end. They offer the same unused keys again. */
export const HELLO_REPEATS_PER_DAY = 5;
/** Times a day a message without a one-time key makes us replace the keys on offer. */
const RENEWS_PER_DAY = 3;
const REFUSED_KEPT = 200;

export const peopleDir = (dir = appDir()): string => join(dir, "people-chat");
export const peopleDbPath = (dir = appDir()): string => join(peopleDir(dir), "chat.db");

/** Refuses a symlink at `path`: it could lead out of the chat's folder. True when something is there. */
export function refuseLink(path: string): boolean {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) throw new Error("people chat: a path in its folder is a symlink");
  return st !== undefined;
}

/** Opens (and on first use creates) the database under `dir`; one of an older layout is replaced (people.schema.ts), which `log` hears. */
export function openPeopleDb(dir = appDir(), log: (line: string) => void = (line) => console.warn(line)): Database {
  const path = peopleDbPath(dir);
  assertTestWriteSafe(path);
  refuseLink(peopleDir(dir));
  ensureDir(peopleDir(dir));
  for (;;) {
    refuseLink(path);
    const db = openOnce(path, log);
    if (db) return db;
  }
}

/** Null: the file was moved aside meanwhile, open the new one. */
function openOnce(path: string, log: (line: string) => void): Database | null {
  const inode = inodeOf(path);
  const db = new Database(path, { create: true });
  try {
    chmodSync(path, 0o600); // the journal takes the mode of the database
    db.run(`PRAGMA busy_timeout = ${BUSY_MS}`); // first: the server and the host open it at the same time
    db.run("PRAGMA journal_mode = DELETE");
    db.run("PRAGMA synchronous = FULL");
    db.run("PRAGMA secure_delete = ON");
    db.run("PRAGMA temp_store = MEMORY");
    if (settleLayout(db, path, inode, log)) return db;
  } catch (err) {
    db.close();
    throw new Error(`open ${path}: ${(err as Error).message}`, { cause: err });
  }
  db.close();
  return null;
}

/** Writes the database anew, which removes what deleted rows left between pages. It locks the file for that moment: once a day, when nothing is sent. */
export const compactDb = (db: Database): void => void db.run("VACUUM");

// ---------------------------------------------------------------- own keys, one set per contact

type KeyKind = "spk" | "opk";
/**
 * `own_at`, `peer_at`: the `at` of the last hello given and taken. `said_at`: when ours was made by our clock. `owes`: they lack our keys.
 * `waiting_since`: our first hello without an answer.
 */
interface HelloRow {
  own_at: number | null; said_at: number | null; waiting_since: number | null; peer_at: number | null; fresh_at: number | null; caps: string | null; clock: number;
  owes: number; repeats: number; repeats_from: number; renews: number; renews_from: number;
}
export const helloRow = (db: Database, device: string): HelloRow | null => db.query("SELECT * FROM hello WHERE device = ?").get(device) as HelloRow | null;
/** Time since `at`; endless when `at` lies ahead, which only a clock that went back leaves behind. */
const since = (at: number | null, now: number): number => (at === null || at > now ? Infinity : now - at);

/** Own keys on offer: not retired, and made within `span` (a time ahead of now is a wrong clock's). */
const offered = (db: Database, device: string, kind: KeyKind, span: number, now: number) =>
  db.query("SELECT id, pub FROM own_prekeys WHERE device = ? AND kind = ? AND retired = 0 AND made_at > ? AND made_at <= ? ORDER BY made_at DESC, id").all(device, kind, now - span, now) as Pre[];

/** Notes that this contact may lack our keys, unless a hello went out within the last day: a forged message can't make us send one after another. */
export function oweHello(db: Database, device: string, now: number): void {
  if (since(helloRow(db, device)?.said_at ?? null, now) >= HELLO_REPEAT_MS) db.query("UPDATE hello SET owes = 1 WHERE device = ?").run(device);
}

/**
 * For a new authentic message without a one-time key: they have none of ours left, whatever we count. A relay that loses messages can
 * bring that about, and every later message would lack one. The keys on offer are retired (messages on their way still open), which
 * makes a hello with new ones due. Not right after a hello, and a few times a day only.
 */
export function renewOneTimeKeys(db: Database, device: string, now: number): void {
  const h = helloRow(db, device);
  const newDay = since(h?.renews_from ?? null, now) >= DAY_MS;
  if (!h || since(h.said_at, now) < HELLO_GAP_MS || (!newDay && h.renews >= RENEWS_PER_DAY)) return;
  if (db.query("UPDATE own_prekeys SET retired = 1 WHERE device = ? AND kind = 'opk' AND retired = 0").run(device).changes === 0) return;
  db.query("UPDATE hello SET renews = ?, renews_from = ? WHERE device = ?").run(newDay ? 1 : h.renews + 1, newDay ? now : h.renews_from, device);
}

/** Whether this contact needs a hello from us now: never sent, owed, no answer for a day, a new weekly key, or one-time keys running low. */
export function helloDue(db: Database, device: string, now: number): boolean {
  const h = helloRow(db, device);
  if (!h?.own_at) return true;
  const said = since(h.said_at, now), repeats = since(h.repeats_from, now) >= DAY_MS ? 0 : h.repeats;
  if (h.owes && repeats < HELLO_REPEATS_PER_DAY && said >= HELLO_GAP_MS * 4 ** repeats) return true;
  if (h.caps === null && said >= HELLO_REPEAT_MS) return true;
  return offered(db, device, "spk", SPK_RENEW_MS, now).length === 0 || offered(db, device, "opk", OPK_OFFER_MS, now).length < OPK_RESTOCK_BELOW;
}

/**
 * What the next hello to `device` offers (sign it with `makeHello`): a signed prekey at most a week old and every one-time key still
 * unused, filled up when low. `at` only ever grows, also when this computer's clock went back; only a last one more than a day ahead is
 * forgotten: it came from a wrong clock and nobody took it. `queue` runs in the same transaction, so a crash can't note a hello as said
 * that is not in the queue.
 */
export async function offerKeys(db: Database, device: string, now: number, queue: (h: Omit<Hello, "t" | "sig">) => void = () => undefined): Promise<Omit<Hello, "t" | "sig">> {
  const have = offered(db, device, "opk", OPK_OFFER_MS, now).length;
  const fresh: [KeyKind, OwnPre][] = [];
  if (!offered(db, device, "spk", SPK_RENEW_MS, now).length) fresh.push(["spk", await newPrekey()]);
  for (let n = have < OPK_RESTOCK_BELOW ? have : OPK_COUNT; n < OPK_COUNT; n++) fresh.push(["opk", await newPrekey()]);
  return db.transaction(() => {
    // an id that is taken by chance (1 in 2^32) is left out: one key fewer, never a key replaced
    for (const [kind, k] of fresh) db.query("INSERT OR IGNORE INTO own_prekeys (device, kind, id, pub, priv, made_at, offered_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(device, kind, k.id, k.pub, k.priv, now, now);
    const last = helloRow(db, device);
    const before = last?.own_at && last.own_at <= now + HELLO_AHEAD_MAX_MS ? last.own_at : 0;
    const at = Math.max(now, before + 1), ack = last?.caps ? (last.peer_at ?? 0) : 0; // 0 also after `forgetKeys`: their keys are gone here
    const newDay = since(last?.repeats_from ?? null, now) >= DAY_MS;
    const [repeats, from] = !last?.owes ? [last?.repeats ?? 0, last?.repeats_from ?? 0] : newDay ? [1, now] : [last.repeats + 1, last.repeats_from];
    db.query(`INSERT INTO hello (device, own_at, said_at, waiting_since) VALUES (?1, ?2, ?3, ?3) ON CONFLICT(device) DO UPDATE SET own_at = ?2, said_at = ?3,
      owes = 0, repeats = ?4, repeats_from = ?5, waiting_since = CASE WHEN caps IS NULL THEN COALESCE(waiting_since, ?3) END`).run(device, at, now, repeats, from);
    const spk = offered(db, device, "spk", SPK_RENEW_MS, now)[0]!;
    const opks = offered(db, device, "opk", OPK_OFFER_MS, now).slice(0, OPK_COUNT);
    for (const [kind, k] of [["spk", spk] as const, ...opks.map((o) => ["opk", o] as const)]) db.query("UPDATE own_prekeys SET offered_at = ? WHERE device = ? AND kind = ? AND id = ?").run(now, device, kind, k.id);
    const h = { at, ack, caps: [...OWN_CAPS], spk, opks };
    queue(h);
    return h;
  }).immediate();
}

/** The private keys a message names (`opk` 0: none), only those made for this contact; null when one is gone or never was. */
export function ownKeys(db: Database, device: string, spk: number, opk: number): { spk: string; opk: string | null } | null {
  const priv = (kind: KeyKind, id: number) => (db.query("SELECT priv FROM own_prekeys WHERE device = ? AND kind = ? AND id = ?").get(device, kind, id) as { priv: string } | null)?.priv ?? null;
  const [s, o] = [priv("spk", spk), opk === 0 ? null : priv("opk", opk)];
  return s === null || (opk !== 0 && o === null) ? null : { spk: s, opk: o };
}

/** Deletes a one-time private key; false when it was used already. Call it inside the transaction that stores its message. */
export const burnOneTimeKey = (db: Database, device: string, opk: number): boolean =>
  db.query("DELETE FROM own_prekeys WHERE device = ? AND kind = 'opk' AND id = ?").run(device, opk).changes === 1;

/** Deletes own private keys 30 days after a hello last offered them. */
export function pruneOwnKeys(db: Database, now: number): number {
  db.query("UPDATE own_prekeys SET offered_at = ?1 WHERE offered_at > ?1 + ?2").run(now, DAY_MS); // offered under a clock that was ahead: counts from now
  return db.query("DELETE FROM own_prekeys WHERE offered_at <= ?").run(now - SPK_KEEP_MS).changes;
}

// ---------------------------------------------------------------- the contact's keys

/** saved; old: not newer than the last one (a repeat); clock: more than a day ahead, "the clock of one of the two computers is wrong". */
export type HelloResult = "saved" | "old" | "clock";

/** Keeps the keys and abilities of a hello that `openControl` returned. Its one-time keys replace the old ones; a spent key stays spent. */
export function saveHello(db: Database, device: string, h: Hello, now: number): HelloResult {
  return db.transaction((): HelloResult => {
    // a refused time stays refused, or the relay could deliver that hello again once its time has come
    const refuseAt = (at: number) => {
      db.query("INSERT OR IGNORE INTO refused_hellos (device, at) VALUES (?, ?)").run(device, at);
      db.query("DELETE FROM refused_hellos WHERE device = ?1 AND seq NOT IN (SELECT seq FROM refused_hellos WHERE device = ?1 ORDER BY seq DESC LIMIT ?2)").run(device, REFUSED_KEPT);
    };
    // before the clock check: the relay can't bring back "the clock is wrong" with a hello it kept
    if (db.query("SELECT 1 FROM refused_hellos WHERE device = ? AND at = ?").get(device, h.at)) return "old";
    if (h.at > now + HELLO_AHEAD_MAX_MS) {
      refuseAt(h.at);
      db.query("INSERT INTO hello (device, clock) VALUES (?, 1) ON CONFLICT(device) DO UPDATE SET clock = 1").run(device);
      return "clock";
    }
    let last = helloRow(db, device)?.peer_at ?? 0;
    if (last > now + HELLO_AHEAD_MAX_MS) { // taken while our own clock was ahead: it must not shut out every later one
      refuseAt(last);
      last = 0;
    }
    if (h.at <= last) return "old";
    const listed = new Map<string, Pre>([[`spk${h.spk.id}`, h.spk], ...h.opks.map((k) => [`opk${k.id}`, k] as const)]);
    for (const k of db.query("SELECT kind, id, pub FROM peer_prekeys WHERE device = ?").all(device) as { kind: KeyKind; id: number; pub: string }[]) {
      if (listed.get(k.kind + k.id)?.pub !== k.pub) db.query("DELETE FROM peer_prekeys WHERE device = ? AND kind = ? AND id = ?").run(device, k.kind, k.id);
    }
    for (const [key, k] of listed) db.query("INSERT OR IGNORE INTO peer_prekeys (device, kind, id, pub) VALUES (?, ?, ?, ?)").run(device, key.slice(0, 3), k.id, k.pub);
    // sealed with older keys and not out yet: sealed again with these
    db.query("UPDATE out SET envelope = NULL WHERE device = ? AND kind = 'msg' AND sent_at IS NULL").run(device);
    // and one that got lost four times gets another four tries
    db.query("UPDATE out SET seals = 0 WHERE device = ? AND kind = 'msg'").run(device);
    // a hello can wait at the relay for days: its age counts from its own time, but never from the future
    db.query(`INSERT INTO hello (device, peer_at, fresh_at, caps) VALUES (?1, ?2, ?3, ?4)
      ON CONFLICT(device) DO UPDATE SET peer_at = ?2, fresh_at = ?3, caps = ?4, clock = 0, waiting_since = NULL`).run(device, h.at, Math.min(h.at, now), JSON.stringify(h.caps));
    db.query("UPDATE hello SET owes = ? WHERE device = ?").run(h.ack === 0 ? 1 : 0, device); // they have no keys of ours
    return "saved";
  }).immediate();
}

/** True while a message sealed with this contact's keys can still be opened after 14 days at the relay. */
export function peerKeysFresh(db: Database, device: string, now: number): boolean {
  const h = helloRow(db, device);
  return !!h && h.caps !== null && h.fresh_at !== null && now - h.fresh_at < PEER_KEYS_FRESH_MS && h.fresh_at <= now + DAY_MS;
}

/**
 * The contact's keys for one message; its one-time key is spent by this call, even if the message is never sent. `opk` null: none left.
 * Null: no hello yet, or none for 16 days, so they may have deleted the private keys; the message waits for the next hello.
 */
export function takePeerKeys(db: Database, device: string, now: number): { spk: Pre; opk: Pre | null } | null {
  return db.transaction(() => {
    if (!peerKeysFresh(db, device, now)) return null;
    const pick = (kind: KeyKind) => db.query("SELECT id, pub FROM peer_prekeys WHERE device = ? AND kind = ? AND spent = 0 LIMIT 1").get(device, kind) as Pre | null;
    const [spk, opk] = [pick("spk"), pick("opk")];
    if (!spk) return null;
    if (opk) db.query("UPDATE peer_prekeys SET spent = 1 WHERE device = ? AND kind = 'opk' AND id = ?").run(device, opk.id);
    return { spk, opk };
  }).immediate();
}

/**
 * For a contact that was unlinked: every key and everything waiting to go out is deleted, and linking again starts clean. Only the time of
 * their last hello stays (never one ahead of now), so no older hello comes back.
 */
export function forgetKeys(db: Database, device: string, now: number): void {
  db.transaction(() => {
    for (const table of ["own_prekeys", "peer_prekeys", "out"]) db.query(`DELETE FROM ${table} WHERE device = ?`).run(device);
    db.query("UPDATE messages SET state = 'failed' WHERE device = ? AND mine = 1 AND state = 'waiting'").run(device);
    db.query(`UPDATE hello SET own_at = MIN(own_at, ?1), said_at = NULL, waiting_since = NULL, peer_at = MIN(peer_at, ?1), fresh_at = NULL, caps = NULL, clock = 0,
      owes = 0, repeats = 0, repeats_from = 0, renews = 0, renews_from = 0 WHERE device = ?2`).run(now, device);
  }).immediate();
}

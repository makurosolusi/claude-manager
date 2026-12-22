import { Database } from "bun:sqlite";
import { chmodSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { ensureDir } from "../host/vault.files.ts";
import { newPrekey, type OwnPre } from "./people.crypto.ts";
import { OPK_COUNT, OPK_RESTOCK_BELOW, OWN_CAPS, SPK_KEEP_MS, SPK_RENEW_MS, type Hello, type Pre } from "./people.types.ts";

// The people chat's own database, <app dir>/people-chat/chat.db (folder 0700, file 0600), and the one-time keys in it.
// Deleted rows are zeroed (secure_delete) and the rollback journal is deleted after every commit. Not WAL: its file keeps old pages,
// so a deleted one-time private key would stay readable in it. Not promised: the blocks of the deleted journal, an SSD's spare
// blocks, a snapshot or a Time Machine copy can still hold old content; the text of kept messages is plain here (FileVault's job).

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chats (
  device TEXT PRIMARY KEY, name TEXT, nickname TEXT, muted INTEGER NOT NULL DEFAULT 0, keep INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, mine INTEGER NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
  kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', re TEXT, file TEXT, state TEXT,
  told TEXT NOT NULL DEFAULT '', read_at INTEGER, quiet INTEGER NOT NULL DEFAULT 0, gone INTEGER NOT NULL DEFAULT 0, UNIQUE (device, mine, id));
CREATE INDEX IF NOT EXISTS messages_chat ON messages(device, gone, seq);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY, device TEXT, mine INTEGER NOT NULL, wire TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
  key TEXT, chunks INTEGER NOT NULL, have BLOB NOT NULL, sent BLOB NOT NULL, thumb TEXT, picture TEXT, state TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE (device, mine, wire));
CREATE TABLE IF NOT EXISTS out (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, body TEXT, envelope TEXT,
  seals INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0, sent_at INTEGER, UNIQUE (device, id));
CREATE TABLE IF NOT EXISTS own_prekeys (
  device TEXT NOT NULL, kind TEXT NOT NULL, id INTEGER NOT NULL, pub TEXT NOT NULL, priv TEXT NOT NULL,
  made_at INTEGER NOT NULL, offered_at INTEGER NOT NULL, PRIMARY KEY (device, kind, id));
CREATE TABLE IF NOT EXISTS peer_prekeys (
  device TEXT NOT NULL, kind TEXT NOT NULL, id INTEGER NOT NULL, pub TEXT NOT NULL, spent INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (device, kind, id));
CREATE TABLE IF NOT EXISTS hello (
  device TEXT PRIMARY KEY, own_at INTEGER, waiting_since INTEGER, peer_at INTEGER, fresh_at INTEGER, caps TEXT, clock INTEGER NOT NULL DEFAULT 0, owes INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sent (at INTEGER NOT NULL, kind TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS sent_at ON sent(at);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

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

export const peopleDir = (dir = appDir()): string => join(dir, "people-chat");
export const peopleDbPath = (dir = appDir()): string => join(peopleDir(dir), "chat.db");

/** Refuses a symlink at `path`: it could lead out of the chat's folder. True when something is there. */
export function refuseLink(path: string): boolean {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) throw new Error("people chat: a path in its folder is a symlink");
  return st !== undefined;
}

/** Opens (and on first use creates) the database under `dir`. */
export function openPeopleDb(dir = appDir()): Database {
  const path = peopleDbPath(dir);
  assertTestWriteSafe(path);
  refuseLink(peopleDir(dir));
  ensureDir(peopleDir(dir));
  refuseLink(path);
  const db = new Database(path, { create: true });
  try {
    chmodSync(path, 0o600); // the journal takes the mode of the database
    db.run(`PRAGMA busy_timeout = ${BUSY_MS}`); // first: the server and the host open it at the same time
    db.run("PRAGMA journal_mode = DELETE");
    db.run("PRAGMA synchronous = FULL");
    db.run("PRAGMA secure_delete = ON");
    db.run("PRAGMA temp_store = MEMORY");
    db.exec(SCHEMA);
  } catch (err) {
    db.close();
    throw new Error(`open ${path}: ${(err as Error).message}`, { cause: err });
  }
  return db;
}

// ---------------------------------------------------------------- own keys, one set per contact

type KeyKind = "spk" | "opk";
interface HelloRow { own_at: number | null; waiting_since: number | null; peer_at: number | null; fresh_at: number | null; caps: string | null; clock: number; owes: number }
export const helloRow = (db: Database, device: string): HelloRow | null => db.query("SELECT * FROM hello WHERE device = ?").get(device) as HelloRow | null;

const offered = (db: Database, device: string, kind: KeyKind, madeAfter: number) =>
  db.query("SELECT id, pub FROM own_prekeys WHERE device = ? AND kind = ? AND made_at > ? ORDER BY made_at DESC, id").all(device, kind, madeAfter) as Pre[];

/** Notes that this contact may lack our keys, unless a hello went out within the last day (so two devices never answer each other forever). */
export const oweHello = (db: Database, device: string, now: number): void =>
  void db.query("UPDATE hello SET owes = 1 WHERE device = ? AND own_at <= ?").run(device, now - HELLO_REPEAT_MS);

/** Whether this contact needs a hello from us now: never sent, owed, no answer for a day, a new weekly key, or one-time keys running low. */
export function helloDue(db: Database, device: string, now: number): boolean {
  const h = helloRow(db, device);
  if (!h?.own_at || h.owes) return true;
  if (h.caps === null && now - h.own_at >= HELLO_REPEAT_MS) return true;
  return offered(db, device, "spk", now - SPK_RENEW_MS).length === 0 || offered(db, device, "opk", now - OPK_OFFER_MS).length < OPK_RESTOCK_BELOW;
}

/**
 * What the next hello to `device` offers (sign it with `makeHello`): a signed prekey at most a week old and every one-time key still
 * unused, filled up when low. `at` only ever grows, also when this computer's clock went back.
 */
export async function offerKeys(db: Database, device: string, now: number): Promise<Omit<Hello, "t" | "sig">> {
  const have = offered(db, device, "opk", now - OPK_OFFER_MS).length;
  const fresh: [KeyKind, OwnPre][] = [];
  if (!offered(db, device, "spk", now - SPK_RENEW_MS).length) fresh.push(["spk", await newPrekey()]);
  for (let n = have < OPK_RESTOCK_BELOW ? have : OPK_COUNT; n < OPK_COUNT; n++) fresh.push(["opk", await newPrekey()]);
  return db.transaction(() => {
    // an id that is taken by chance (1 in 2^32) is left out: one key fewer, never a key replaced
    for (const [kind, k] of fresh) db.query("INSERT OR IGNORE INTO own_prekeys (device, kind, id, pub, priv, made_at, offered_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(device, kind, k.id, k.pub, k.priv, now, now);
    const at = Math.max(now, (helloRow(db, device)?.own_at ?? 0) + 1);
    db.query(`INSERT INTO hello (device, own_at, waiting_since) VALUES (?1, ?2, ?3) ON CONFLICT(device) DO UPDATE SET own_at = ?2, owes = 0,
      waiting_since = CASE WHEN caps IS NULL THEN COALESCE(waiting_since, ?3) END`).run(device, at, now);
    const spk = offered(db, device, "spk", now - SPK_RENEW_MS)[0]!;
    const opks = offered(db, device, "opk", now - OPK_OFFER_MS).slice(0, OPK_COUNT);
    for (const [kind, k] of [["spk", spk] as const, ...opks.map((o) => ["opk", o] as const)]) db.query("UPDATE own_prekeys SET offered_at = ? WHERE device = ? AND kind = ? AND id = ?").run(now, device, kind, k.id);
    return { at, caps: [...OWN_CAPS], spk, opks };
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
export const pruneOwnKeys = (db: Database, now: number): number => db.query("DELETE FROM own_prekeys WHERE offered_at <= ?").run(now - SPK_KEEP_MS).changes;

// ---------------------------------------------------------------- the contact's keys

/** saved; old: not newer than the last one (a repeat); clock: more than a day ahead, "the clock of one of the two computers is wrong". */
export type HelloResult = "saved" | "old" | "clock";

/** Keeps the keys and abilities of a hello that `openControl` returned. Its one-time keys replace the old ones; a spent key stays spent. */
export function saveHello(db: Database, device: string, h: Hello, now: number): HelloResult {
  return db.transaction((): HelloResult => {
    if (h.at > now + HELLO_AHEAD_MAX_MS) {
      db.query("INSERT INTO hello (device, clock) VALUES (?, 1) ON CONFLICT(device) DO UPDATE SET clock = 1").run(device);
      return "clock";
    }
    if (h.at <= (helloRow(db, device)?.peer_at ?? 0)) return "old";
    const listed = new Map<string, Pre>([[`spk${h.spk.id}`, h.spk], ...h.opks.map((k) => [`opk${k.id}`, k] as const)]);
    for (const k of db.query("SELECT kind, id, pub FROM peer_prekeys WHERE device = ?").all(device) as { kind: KeyKind; id: number; pub: string }[]) {
      if (listed.get(k.kind + k.id)?.pub !== k.pub) db.query("DELETE FROM peer_prekeys WHERE device = ? AND kind = ? AND id = ?").run(device, k.kind, k.id);
    }
    for (const [key, k] of listed) db.query("INSERT OR IGNORE INTO peer_prekeys (device, kind, id, pub) VALUES (?, ?, ?, ?)").run(device, key.slice(0, 3), k.id, k.pub);
    // a hello can wait at the relay for days: its age counts from its own time, but never from the future
    db.query(`INSERT INTO hello (device, peer_at, fresh_at, caps) VALUES (?1, ?2, ?3, ?4)
      ON CONFLICT(device) DO UPDATE SET peer_at = ?2, fresh_at = ?3, caps = ?4, clock = 0, waiting_since = NULL`).run(device, h.at, Math.min(h.at, now), JSON.stringify(h.caps));
    oweHello(db, device, now); // they repeat theirs while ours is missing there
    return "saved";
  }).immediate();
}

/**
 * The contact's keys for one message; its one-time key is spent by this call, even if the message is never sent. `opk` null: none left.
 * Null: no hello yet, or none for 16 days, so they may have deleted the private keys; the message waits for the next hello.
 */
export function takePeerKeys(db: Database, device: string, now: number): { spk: Pre; opk: Pre | null } | null {
  return db.transaction(() => {
    const h = helloRow(db, device);
    if (!h || h.caps === null || h.fresh_at === null || now - h.fresh_at >= PEER_KEYS_FRESH_MS) return null;
    const pick = (kind: KeyKind) => db.query("SELECT id, pub FROM peer_prekeys WHERE device = ? AND kind = ? AND spent = 0 LIMIT 1").get(device, kind) as Pre | null;
    const [spk, opk] = [pick("spk"), pick("opk")];
    if (!spk) return null;
    if (opk) db.query("UPDATE peer_prekeys SET spent = 1 WHERE device = ? AND kind = 'opk' AND id = ?").run(device, opk.id);
    return { spk, opk };
  }).immediate();
}

/** For a contact that was unlinked: every key and everything waiting to go out is deleted. The hello times stay, so no old hello comes back. */
export function forgetKeys(db: Database, device: string): void {
  db.transaction(() => {
    for (const table of ["own_prekeys", "peer_prekeys", "out"]) db.query(`DELETE FROM ${table} WHERE device = ?`).run(device);
    db.query("UPDATE messages SET state = 'failed' WHERE device = ? AND mine = 1 AND state = 'waiting'").run(device);
    db.query("UPDATE hello SET caps = NULL, waiting_since = NULL, clock = 0 WHERE device = ?").run(device);
  }).immediate();
}

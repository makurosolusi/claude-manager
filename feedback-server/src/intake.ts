import type { Database } from "bun:sqlite";
import { createHmac, randomBytes } from "node:crypto";
import type { BlockKind, IntakeState } from "./validate.admin.ts";

// Everything that decides whether a submit is let in: who sent it (hashed), is it blocked, is intake paused or stopped,
// is today's cap used up. Raw sender ids and addresses are never stored; only a salted hash, cut to HASH_LENGTH.

const HASH_LENGTH = 32;
const SALT_BYTES = 32;
const DAY_MS = 86_400_000;
/** Headers that carry the client address behind Cloudflare or a proxy, in order of trust. */
export const TRUSTED_IP_HEADERS = ["cf-connecting-ip", "x-forwarded-for", "x-real-ip"] as const;
const UNKNOWN_IP = "unknown";

const salts = new WeakMap<Database, string>();

/** The hash salt: generated once and kept in the database, so it needs no environment variable and survives restarts. */
function saltOf(db: Database): string {
  let salt = salts.get(db);
  if (!salt) {
    db.query("INSERT OR IGNORE INTO meta (key, value) VALUES ('salt', ?)").run(randomBytes(SALT_BYTES).toString("hex"));
    salt = (db.query("SELECT value FROM meta WHERE key = 'salt'").get() as { value: string }).value;
    salts.set(db, salt);
  }
  return salt;
}

/** Salted HMAC of a sender id or address, 32 hex characters. */
export const hashValue = (db: Database, value: string): string => createHmac("sha256", saltOf(db)).update(value).digest("hex").slice(0, HASH_LENGTH);

export interface IpSource { requestIP(req: Request): { address: string } | null }

/** The client address: the first trusted proxy header that has one, else the socket address. */
export function ipOf(req: Request, server?: IpSource | null): string {
  for (const h of TRUSTED_IP_HEADERS) {
    const v = req.headers.get(h)?.split(",")[0]?.trim();
    if (v) return v;
  }
  return server?.requestIP(req)?.address ?? UNKNOWN_IP;
}

export interface IntakeStatus { state: IntakeState; projects: string[]; message: string }

const getMeta = (db: Database, key: string): string | null => (db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null)?.value ?? null;
const putMeta = (db: Database, key: string, value: string) => db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);

/** Current intake state; `projects` empty means every project is affected. */
export function getIntake(db: Database): IntakeStatus {
  return {
    state: (getMeta(db, "intake_state") as IntakeState | null) ?? "open",
    projects: JSON.parse(getMeta(db, "intake_projects") ?? "[]") as string[],
    message: getMeta(db, "intake_message") ?? "",
  };
}

/** Sets the intake state; `open` clears the paused projects and the message. */
export function setIntake(db: Database, s: IntakeStatus): IntakeStatus {
  const open = s.state === "open";
  db.transaction(() => {
    putMeta(db, "intake_state", s.state);
    putMeta(db, "intake_projects", JSON.stringify(open ? [] : s.projects));
    putMeta(db, "intake_message", open ? "" : s.message);
  })();
  return getIntake(db);
}

/** True when submits for `project` are paused (all projects, or this one in the paused list). */
export const isPaused = (s: IntakeStatus, project: string): boolean => s.state === "paused" && (s.projects.length === 0 || s.projects.includes(project));

/** Counts a hit on the first matching block and returns true; empty values never match. */
export function hitBlock(db: Database, subject: { sender: string; ip: string; project: string }, now = Date.now()): boolean {
  for (const [kind, value] of [["sender", subject.sender], ["ip", subject.ip], ["project", subject.project]] as [BlockKind, string][]) {
    if (!value) continue;
    if (db.query("UPDATE block SET hits = hits + 1, last_hit_at = ? WHERE kind = ? AND value = ?").run(now, kind, value).changes > 0) return true;
  }
  return false;
}

/** Reports stored today (UTC), new items and repeats together. */
export function storedToday(db: Database, now = Date.now()): number {
  const start = now - (now % DAY_MS);
  const r = db.query("SELECT (SELECT COUNT(*) FROM feedback WHERE created_at >= ?1) + (SELECT COUNT(*) FROM occurrence WHERE created_at >= ?1) AS n").get(start) as { n: number };
  return r.n;
}

/** Seconds until the next UTC midnight, at least 1. */
export const secondsToMidnight = (now = Date.now()): number => Math.max(Math.ceil((DAY_MS - (now % DAY_MS)) / 1000), 1);

export interface BlockRow { kind: BlockKind; value: string; note: string; hits: number; lastHitAt: number | null; createdAt: number }

/** Adds a block (a second add keeps the first row and its hit count). */
export function addBlock(db: Database, kind: BlockKind, value: string, note: string, now = Date.now()): void {
  db.query("INSERT INTO block (kind, value, note, created_at) VALUES (?,?,?,?) ON CONFLICT(kind, value) DO UPDATE SET note = excluded.note").run(kind, value, note, now);
}

/** Removes a block; false when there was none. */
export function removeBlock(db: Database, kind: BlockKind, value: string): boolean {
  return db.query("DELETE FROM block WHERE kind = ? AND value = ?").run(kind, value).changes > 0;
}

/** All blocks with their hit counts. */
export function listBlocks(db: Database): BlockRow[] {
  const rows = db.query("SELECT kind, value, note, hits, last_hit_at, created_at FROM block ORDER BY created_at DESC").all() as { kind: BlockKind; value: string; note: string; hits: number; last_hit_at: number | null; created_at: number }[];
  return rows.map((r) => ({ kind: r.kind, value: r.value, note: r.note, hits: r.hits, lastHitAt: r.last_hit_at, createdAt: r.created_at }));
}

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LoopState } from "./browser.loop.ts";
import type { SecretVault } from "./browser.mask.ts";
import { withFileLock } from "./browser.lock.ts";
import { sessionId, sessionsDir } from "./browser.paths.ts";
import type { SessionRec } from "./browser.types.ts";

/** A session file: SessionRec plus the fields only control and execVerb touch. */
export type StoredSession = SessionRec & {
  /** When the owner took control; null while the agent holds it. */
  ownerSince?: number | null;
  /** Started with ads and trackers blocked (browser.adblock.ts). */
  adsBlocked?: boolean;
  /** Who set the control now: "cli", "dashboard", "manager:<id>" ... */
  controlBy?: string | null;
  /** How long the owner held it, set on hand-back until the next command prints the one note. */
  handBackMs?: number | null;
  /** When a non-read-only verb started; set while it runs, so a takeover waits for it. */
  acting?: number | null;
  /** The `browser qc` that runs in it (browser.qc.guard.ts): its process and when it began. A process that is gone counts as none. */
  checking?: { pid: number; since: number } | null;
  /** Note from the profile store, e.g. that a clone may miss recent logins; shown to the agent on open. */
  warning?: string | null;
  /** When `attention` (the agent needs the owner) was set; one owner notification per value. Null once cleared. */
  needsYouAt?: number | null;
  /** The page (host+path) auto-detection last flagged, so the same challenge page is flagged once per session. */
  needsYouPage?: string | null;
  /** Identical-call counts since the last page change (browser.loop.ts); hashes only. */
  loop?: LoopState | null;
  /** Salted hashes of the secrets typed here, so later output stays masked (browser.mask.ts); never the values. */
  secrets?: SecretVault | null;
  /** When the last step was told aloud (browser.narrate.ts), so narration stays at one line per NARRATE_GAP_MS. */
  narratedAt?: number | null;
  /** Names he said no to here, the newest last: only his own yes runs them, never the witness (browser.ordered.ts). */
  refused?: string[];
  /** When a close began; until the record is gone, only `close` may be sent for it (browser.runner.ts). */
  closing?: number | null;
};

const ID_RE = /^b-[a-z0-9]{1,8}-\d+$/;
const MAX_ID_TRIES = 1000;
const CLAIM_LOCK = ".claim.lock";

/** True for a session id this module made; ids come from the CLI, so nothing else may reach a path. */
export const isSessionId = (id: string) => ID_RE.test(id);

const fileOf = (id: string) => {
  if (!isSessionId(id)) throw new Error(`invalid session id ${JSON.stringify(id)}`);
  return join(sessionsDir(), `${id}.json`);
};

/** Runs fn holding this session's lock, so two processes never interleave a read-modify-write of it. */
const withLock = <T>(id: string, fn: () => T): T => withFileLock(`${fileOf(id)}.lock`, `session ${id}`, fn);

/** Writes to a temp file in the same folder, then renames over the session file: a reader never sees half a file. */
function writeAtomic(id: string, rec: StoredSession): void {
  const file = fileOf(id);
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, JSON.stringify(rec));
  renameSync(tmp, file);
}

/** One session, or null when it has no file (never opened, or closed). */
export function readSession(id: string): StoredSession | null {
  const file = fileOf(id);
  try {
    return JSON.parse(readFileSync(file, "utf8")) as StoredSession;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`session file ${id} is unreadable: ${(e as Error).message}`);
  }
}

/** Every session on file, oldest first. */
export function readSessions(): StoredSession[] {
  if (!existsSync(sessionsDir())) return [];
  const out: StoredSession[] = [];
  for (const f of readdirSync(sessionsDir())) {
    if (!f.endsWith(".json") || !isSessionId(f.slice(0, -5))) continue;
    const rec = readSession(f.slice(0, -5));
    if (rec) out.push(rec);
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Read-modify-write of one session under its lock. `fn` changes only the fields its caller owns; it sees what is on
 * disk now, not what the caller read earlier, so a concurrent control write is never lost. Null: no such session.
 */
export function updateSession(id: string, fn: (rec: StoredSession) => void): StoredSession | null {
  return withLock(id, () => {
    const rec = readSession(id);
    if (!rec) return null;
    fn(rec);
    writeAtomic(id, rec);
    return rec;
  });
}

/** True when the session has a file, readable or not. */
export const hasSession = (id: string): boolean => existsSync(fileOf(id));

/** Deletes the session file. */
export function removeSession(id: string): void {
  withLock(id, () => rmSync(fileOf(id), { force: true }));
}

/** Next number for a caller part: one past the persisted counter and past any live file, so a closed id is never handed out again. */
function nextNumber(part: string): number {
  const seqFile = join(sessionsDir(), `${part}.seq`);
  let n = 0;
  if (existsSync(seqFile)) n = Number.parseInt(readFileSync(seqFile, "utf8"), 10) || 0;
  for (const s of readSessions()) if (s.id.startsWith(`b-${part}-`)) n = Math.max(n, Number(s.id.slice(`b-${part}-`.length)) || 0);
  writeFileSync(seqFile, String(n + 1));
  return n + 1;
}

/**
 * Takes a fresh session id b-<caller>-<n> and writes `make(id)` under it at once, as one step under a global lock: the
 * numbers only go up (kept in a per-caller counter file), so an id is never reused, and with `cap` set the count of
 * live sessions is checked in the same step. Null when the cap is reached.
 */
export function claimSession(callerId: string | null, make: (id: string) => StoredSession): StoredSession;
export function claimSession(callerId: string | null, make: (id: string) => StoredSession, cap: number): StoredSession | null;
export function claimSession(callerId: string | null, make: (id: string) => StoredSession, cap?: number): StoredSession | null {
  mkdirSync(sessionsDir(), { recursive: true });
  return withFileLock(join(sessionsDir(), CLAIM_LOCK), "the session claim", () => {
    if (cap !== undefined && readSessions().length >= cap) return null;
    const named = !sessionId(callerId, 1, () => "").startsWith("b--");
    const part = named ? sessionId(callerId, 1, () => "").slice(2, -2) : "";
    for (let i = 0; i < MAX_ID_TRIES; i++) {
      const id = named ? sessionId(callerId, nextNumber(part), () => "") : sessionId(null, 1);
      if (existsSync(fileOf(id))) continue;
      const rec = make(id);
      writeAtomic(id, rec);
      return rec;
    }
    throw new Error(`no free session id for caller after ${MAX_ID_TRIES} tries`);
  });
}

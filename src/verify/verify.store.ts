import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { beatDir, validBeatId } from "../policy/heartbeat.ts";
import type { ReportRecord } from "./verify.types.ts";

// Report records on disk: `verify/<key>/<rid>.json` (one per worker report), `<rid>.report.md` (the full report text)
// and `_manager.json` (the manager transcript, so a gate outside the Stop hook can scan it). Sync, sqlite-free (hook path).

const RID_FILE_RE = /^r-[0-9a-z]{4,40}$/i;
const META_FILE = "_manager.json";
const SWEEP_STAMP = "_sweep.json";
/** Verify dirs and alert queues untouched this long are removed by the lazy sweep. */
export const VERIFY_KEEP_MS = 7 * 24 * 3600_000;
/** The lazy sweep runs at most this often (stamp file in the verify root). */
export const VERIFY_SWEEP_EVERY_MS = 24 * 3600_000;
const ALERT_FILES = ["_alerts.jsonl", "_alerts.cursor.json"];

/** `<appDir>/verify`, or one manager's dir in it; the key is validated so it can never leave that dir. */
export function verifyDir(key?: string): string {
  if (key !== undefined && !validBeatId(key)) throw new Error(`invalid verify key "${String(key).slice(0, 100)}"`);
  return key === undefined ? join(appDir(), "verify") : join(appDir(), "verify", key);
}

const ridPath = (key: string, rid: string, ext: string) => {
  if (!RID_FILE_RE.test(rid)) throw new Error(`invalid report id "${rid.slice(0, 50)}"`);
  return join(verifyDir(key), `${rid}${ext}`);
};

/** Writes `text` at `path` (dir 0700, file 0600) via temp file + rename. Throws with the path. */
function writeAtomic(dir: string, path: string, text: string): void {
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    throw new Error(`write verify file ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Reads and parses JSON at `path`; null when missing or torn (a torn file is rewritten by the next hook). Other read errors throw with the path. */
function readJson<T>(path: string): T | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`read verify file ${path}: ${(err as Error).message}`, { cause: err });
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return null; // torn by a concurrent write
  }
}

/** Writes a record (and, at most once a day, sweeps stale verify dirs and alert queues). */
export function writeRecord(r: ReportRecord, now = Date.now()): void {
  writeAtomic(verifyDir(r.key), ridPath(r.key, r.rid, ".json"), JSON.stringify(r));
  const stamp = readJson<{ at?: unknown }>(join(verifyDir(), SWEEP_STAMP));
  if (typeof stamp?.at === "number" && now - stamp.at < VERIFY_SWEEP_EVERY_MS) return;
  writeAtomic(verifyDir(), join(verifyDir(), SWEEP_STAMP), JSON.stringify({ at: now }));
  sweepStale(now);
}

const mtimeOr0 = (path: string): number => {
  try {
    return statSync(path).mtimeMs;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw new Error(`stat ${path}: ${(err as Error).message}`, { cause: err });
  }
};

/**
 * Removes `verify/<key>/` dirs whose newest file is older than VERIFY_KEEP_MS, and alert queues (`heartbeat/<key>/_alerts*`)
 * as old. The host tick sweeps whole heartbeat dirs after a day, but only while the host runs; terminal sessions rely on this.
 */
export function sweepStale(now = Date.now()): { verify: number; alerts: number } {
  let verify = 0;
  let alerts = 0;
  for (const key of verifyKeys()) {
    const dir = verifyDir(key);
    const newest = Math.max(mtimeOr0(dir), ...listDir(dir).map((f) => mtimeOr0(join(dir, f))));
    if (now - newest <= VERIFY_KEEP_MS) continue;
    rmSync(dir, { recursive: true, force: true });
    verify++;
  }
  for (const key of listDir(beatDir()).filter(validBeatId)) {
    const paths = ALERT_FILES.map((f) => join(beatDir(key), f));
    const newest = Math.max(...paths.map(mtimeOr0));
    if (newest === 0 || now - newest <= VERIFY_KEEP_MS) continue;
    for (const p of paths) rmSync(p, { force: true });
    alerts++;
  }
  return { verify, alerts };
}

export function readRecord(key: string, rid: string): ReportRecord | null {
  const r = readJson<ReportRecord>(ridPath(key, rid, ".json"));
  return r && r.v === 1 && r.rid === rid ? r : null;
}

/** Saves the full report text; returns its path. */
export function saveReport(key: string, rid: string, text: string): string {
  const path = ridPath(key, rid, ".report.md");
  writeAtomic(verifyDir(key), path, text);
  return path;
}

const listDir = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list verify dir ${dir}: ${(err as Error).message}`, { cause: err });
  }
};

/** Every record of one manager, oldest first. */
export function listRecords(key: string): ReportRecord[] {
  const rids = listDir(verifyDir(key)).filter((f) => f.endsWith(".json") && !f.startsWith("_")).map((f) => f.slice(0, -".json".length));
  return rids.filter((rid) => RID_FILE_RE.test(rid)).flatMap((rid) => readRecord(key, rid) ?? []).sort((a, b) => a.at.localeCompare(b.at));
}

/** Manager keys that have records. */
export const verifyKeys = (): string[] => listDir(verifyDir()).filter(validBeatId);

/** The record with this rid under any manager, newest first when several match; null when none. */
export function findRecord(rid: string): ReportRecord | null {
  if (!RID_FILE_RE.test(rid)) return null;
  const hits = verifyKeys().flatMap((k) => readRecord(k, rid) ?? []);
  return hits.sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}

/** Remembers the manager session's transcript (written by the SubagentStop hook). */
export const writeManagerMeta = (key: string, transcript: string): void =>
  writeAtomic(verifyDir(key), join(verifyDir(key), META_FILE), JSON.stringify({ transcript }));

/** The manager transcript last seen for `key`, or null. */
export function readManagerTranscript(key: string): string | null {
  const m = readJson<{ transcript?: unknown }>(join(verifyDir(key), META_FILE));
  return typeof m?.transcript === "string" && m.transcript ? m.transcript : null;
}

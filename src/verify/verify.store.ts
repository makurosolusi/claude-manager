import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { validBeatId } from "../policy/heartbeat.ts";
import type { ReportRecord } from "./verify.types.ts";

// Report records on disk: `verify/<key>/<rid>.json` (one per worker report), `<rid>.report.md` (the full report text)
// and `_manager.json` (the manager transcript, so a gate outside the Stop hook can scan it). Sync, sqlite-free (hook path).

const RID_FILE_RE = /^r-[0-9a-z]{4,40}$/i;
const META_FILE = "_manager.json";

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

export const writeRecord = (r: ReportRecord): void => writeAtomic(verifyDir(r.key), ridPath(r.key, r.rid, ".json"), JSON.stringify(r));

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

import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
  constants,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { appDir } from "../app.paths.ts";
import { SLEEP_KEEP, SLEEP_SESSION_RE } from "./policy.sleep.constants.ts";

export { SLEEP_KEEP, SLEEP_SESSION_RE } from "./policy.sleep.constants.ts";
/** One appended message is cut at this many bytes. */
export const REPORT_MESSAGE_MAX = 64 * 1024;
/** A session report stops growing at this size (a short cap marker may overshoot it). */
export const REPORT_SESSION_MAX = 1024 * 1024;
/** Upper bound for one `readReport` call (API total output cap). */
export const REPORT_READ_MAX = 256 * 1024;

const [FILE_MODE, DIR_MODE] = [0o600, 0o700];
const STAMP_RE = /^[A-Za-z0-9_-]+$/;
const MSG_MARKER = "\n[message truncated]\n";
const CAP_MARKER = "\n[session report cap reached; further messages dropped]\n";

export interface SleepState {
  count: number;
  lastHash: string | null;
  /** Local calendar day (`YYYY-MM-DD`) `count` belongs to; a count from another day is spent. */
  day?: string;
}

export type AppendResult = "written" | "truncated" | "capped";

const root = () => join(appDir(), "sleep");

/** Filesystem-safe stamp for a `since` ISO time (`2026-11-28T23:10:00.000Z` -> `2026-11-28T23-10-00Z`). */
export function sinceStamp(sinceIso: string): string {
  const stamp = sinceIso.replace(/\.\d+/, "").replace(/:/g, "-");
  if (!STAMP_RE.test(stamp)) throw new Error(`invalid sleep since time: ${JSON.stringify(sinceIso.slice(0, 40))}`);
  return stamp;
}

function checkSession(sessionId: string): string {
  if (typeof sessionId !== "string" || !SLEEP_SESSION_RE.test(sessionId)) {
    throw new Error("invalid session id: expected 1-128 characters of letters, digits, '-' or '_'");
  }
  return sessionId;
}

const dirOf = (sinceIso: string) => join(root(), sinceStamp(sinceIso));
const reportPath = (sinceIso: string, id: string) => join(dirOf(sinceIso), `${checkSession(id)}.md`);
const statePath = (sinceIso: string, id: string) => join(dirOf(sinceIso), `${checkSession(id)}.state.json`);

/** Creates (mode 0700) and returns the directory holding one sleep's reports. */
export function sleepDir(sinceIso: string): string {
  const dir = dirOf(sinceIso);
  try {
    mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  } catch (err) {
    throw new Error(`create sleep dir ${dir}: ${(err as Error).message}`, { cause: err });
  }
  return dir;
}

/** Appends one timestamped message to the session report in a single write; caps per message and per file. */
export function appendReport(sinceIso: string, sessionId: string, message: string): AppendResult {
  const path = reportPath(sinceIso, sessionId); // validates before anything is created
  sleepDir(sinceIso);
  let body = Buffer.from(message, "utf8");
  let result: AppendResult = "written";
  if (body.length > REPORT_MESSAGE_MAX) {
    body = Buffer.concat([body.subarray(0, REPORT_MESSAGE_MAX), Buffer.from(MSG_MARKER)]);
    result = "truncated";
  }
  let entry = Buffer.concat([Buffer.from(`\n## ${new Date().toISOString()}\n\n`), body, Buffer.from("\n")]);
  try {
    const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, FILE_MODE);
    try {
      const room = REPORT_SESSION_MAX - fstatSync(fd).size;
      if (room <= 0) return "capped";
      if (entry.length > room) {
        entry = Buffer.concat([entry.subarray(0, room), Buffer.from(CAP_MARKER)]);
        result = "capped";
      }
      writeSync(fd, entry);
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    throw new Error(`append report ${path}: ${(err as Error).message}`, { cause: err });
  }
  return result;
}

/** Counter state for the Stop hook; zeros when nothing was written yet. */
export function readState(sinceIso: string, sessionId: string): SleepState {
  const path = statePath(sinceIso, sessionId);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { count: 0, lastHash: null };
    throw new Error(`read state ${path}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const v = JSON.parse(text) as Partial<SleepState>;
    return { count: Number.isInteger(v.count) ? (v.count as number) : 0, lastHash: typeof v.lastHash === "string" ? v.lastHash : null, ...(typeof v.day === "string" ? { day: v.day } : {}) };
  } catch (err) {
    throw new Error(`invalid state JSON in ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Atomic state write: tmp file (0600) then rename. */
export function writeState(sinceIso: string, sessionId: string, state: SleepState): void {
  const path = statePath(sinceIso, sessionId);
  sleepDir(sinceIso);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ count: state.count, lastHash: state.lastHash, day: state.day })}\n`, { mode: FILE_MODE });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write state ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Session reports of one sleep with their sizes, newest first (mtime, then id); empty when the sleep has none. */
export function listReports(sinceIso: string): { sessionId: string; bytes: number }[] {
  const dir = dirOf(sinceIso);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list reports ${dir}: ${(err as Error).message}`, { cause: err });
  }
  return names
    .filter((n) => n.endsWith(".md") && SLEEP_SESSION_RE.test(n.slice(0, -3)))
    .map((n) => ({ sessionId: n.slice(0, -3), st: statSync(join(dir, n)) }))
    .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0))
    .map(({ sessionId, st }) => ({ sessionId, bytes: st.size }));
}

/** Reads at most `maxBytes` (never above REPORT_READ_MAX) of a session report; "" when missing. */
export function readReport(sinceIso: string, sessionId: string, maxBytes: number = REPORT_READ_MAX): string {
  const path = reportPath(sinceIso, sessionId);
  const cap = Math.max(0, Math.min(Math.floor(maxBytes), REPORT_READ_MAX));
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw new Error(`read report ${path}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const buf = Buffer.alloc(Math.min(cap, fstatSync(fd).size));
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch (err) {
    throw new Error(`read report ${path}: ${(err as Error).message}`, { cause: err });
  } finally {
    closeSync(fd);
  }
}

/** Sleep stamps (real directories only), newest first. */
export function listSleeps(): string[] {
  let names: string[];
  try {
    names = readdirSync(root());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list sleeps ${root()}: ${(err as Error).message}`, { cause: err });
  }
  // Stamps are fixed-width UTC ISO strings, so a reverse lexical sort is newest first.
  return names.filter((n) => STAMP_RE.test(n) && lstatSync(join(root(), n)).isDirectory()).sort().reverse();
}

/** Deletes all but the `keep` newest sleep directories; returns the removed stamps. Never touches paths outside the sleep root. */
export function pruneSleeps(keep: number = SLEEP_KEEP): string[] {
  const base = resolve(root());
  const doomed = listSleeps().slice(Math.max(0, keep));
  for (const stamp of doomed) {
    const target = resolve(base, stamp);
    if (!target.startsWith(base + sep) || target === base) throw new Error(`refusing to prune outside sleep root: ${stamp}`);
    try {
      rmSync(target, { recursive: true, force: true });
    } catch (err) {
      throw new Error(`prune sleep ${target}: ${(err as Error).message}`, { cause: err });
    }
  }
  return doomed;
}

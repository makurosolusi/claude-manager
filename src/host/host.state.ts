import {
  appendFileSync, chmodSync, closeSync, copyFileSync, existsSync, fstatSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, truncateSync, writeFileSync,
} from "node:fs";
import { basename } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { backfillTitles } from "../server/chat.title.ts";
import { noteProblem } from "../work/work.problems.ts";
import { backfillLabels } from "./manager.label.ts";
import type { HostState, ManagerRecord } from "./host.types.ts";
import { ensureHostDir, hostLogPath, hostPidPath, hostStartsPath, hostStatePath } from "./host.paths.ts";

const FILE_MODE = 0o600;
/** state.json is written at most this long after the first unsaved change (PLAN/10 §4.1). */
export const STATE_DEBOUNCE_MS = 1000;
/** host.log rotates at this size, keeping one old file (PLAN/10 §4.2). */
export const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
const TAIL_BYTES = 4096;
const TAIL_LINE_MAX = 300;

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isEnoent = (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT";

export const emptyState = (): HostState => ({ version: 1, managers: [], pins: {} });

/** Text of `path`, or null when it doesn't exist. */
function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if (isEnoent(err)) return null;
    throw new Error(`read ${path}: ${msg(err)}`, { cause: err });
  }
}

/** Atomic write: tmp file (0600) then rename. */
function writeAtomic(path: string, text: string): void {
  assertTestWriteSafe(path);
  ensureHostDir();
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: FILE_MODE });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${msg(err)}`, { cause: err });
  }
}

/** Host state; a missing file reads as empty. A broken or unknown-version file throws (never silently reset). */
export function loadState(path = hostStatePath()): HostState {
  const text = readOrNull(path);
  if (text === null) return emptyState();
  let v: Partial<HostState>;
  try {
    v = JSON.parse(text) as Partial<HostState>;
  } catch (err) {
    throw new Error(`invalid host state JSON in ${path}: ${msg(err)}`, { cause: err });
  }
  if (v?.version !== 1) throw new Error(`unsupported host state version in ${path}: ${JSON.stringify(v?.version)}`);
  if (!Array.isArray(v.managers) || typeof v.pins !== "object" || v.pins === null || Array.isArray(v.pins)) {
    throw new Error(`invalid host state in ${path}: expected managers[] and pins{}`);
  }
  return { version: 1, managers: v.managers, pins: v.pins };
}

/**
 * What the registry constructor needs of each record (it runs outside recovery, so a bad one must fail here): an
 * object with an id and a cwd, `restarts` an array when set. `loadState` stays lenient: readers that need one field
 * (the dashboard reads only cwds or ids) must not lose every manager over a partial record.
 */
function isBootRecord(m: unknown): m is ManagerRecord {
  const r = m as Partial<ManagerRecord> | null;
  return !!r && typeof r === "object" && !Array.isArray(r) && typeof r.id === "string" && r.id !== "" && typeof r.cwd === "string" &&
    (r.restarts === undefined || Array.isArray(r.restarts));
}

/** `loadState` plus a per-record check; a missing `restarts` defaults to []. Throws on a bad record or pin. */
export function loadBootState(path = hostStatePath()): HostState {
  const s = loadState(path);
  const bad = s.managers.findIndex((m) => !isBootRecord(m));
  if (bad >= 0) throw new Error(`invalid host state in ${path}: manager #${bad} needs an id, a cwd and restarts[]`);
  if (Object.values(s.pins).some((id) => typeof id !== "string")) throw new Error(`invalid host state in ${path}: pins must map to session ids`);
  const managers = s.managers.map((m) => ({ ...m, restarts: m.restarts ?? [] }));
  backfillTitles(managers); // chats saved before titles were kept on the record
  backfillLabels(managers); // managers made before they had a permanent identity label
  return { ...s, managers };
}

/**
 * The host's boot read: like `loadBootState`, but a broken, unknown-version or bad-record file is moved aside as
 * `state.json.corrupt-<ts>` (0600, kept for the owner) and `rebuild()` supplies the managers, as it does when the file is
 * gone (none on a first start). Never throws on the file. `corrupt` names the saved copy for the host warning, else null.
 */
export function loadStateOrRecover(rebuild: () => ManagerRecord[], path = hostStatePath(), now = new Date()): { state: HostState; corrupt: string | null } {
  try {
    if (existsSync(path)) return { state: loadBootState(path), corrupt: null };
    const managers = rebuild();
    if (managers.length) hostLog(`state file missing; ${managers.length} chat(s) rebuilt from owned.json`);
    backfillLabels(managers);
    return { state: { ...emptyState(), managers }, corrupt: null };
  } catch (err) {
    const saved = `${path}.corrupt-${now.toISOString().replace(/[:.]/g, "-")}`;
    let corrupt = basename(saved);
    try {
      renameSync(path, saved);
      chmodSync(saved, FILE_MODE);
      hostLog(`state file unusable (${msg(err)}); saved as ${saved}, rebuilding from owned.json`);
    } catch (moveErr) {
      corrupt = `${basename(path)} (moving it aside failed: ${msg(moveErr)})`;
      hostLog(`state file unusable (${msg(err)}) and could not be moved aside: ${msg(moveErr)}`);
    }
    const managers = rebuild();
    backfillLabels(managers);
    return { state: { version: 1, managers, pins: {} }, corrupt };
  }
}

/** Writes state now (atomic, 0600). */
export function saveState(state: HostState, path = hostStatePath()): void {
  writeAtomic(path, `${JSON.stringify(state, null, 2)}\n`);
}

// The target path is fixed when the change is scheduled, not when the timer fires: a write resolved at flush time lands in
// whatever HOME is current then (in tests, the next test's temp home, overwriting its state.json).
let pending: { state: HostState; path: string } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Schedules a write of the latest state within STATE_DEBOUNCE_MS of the first unsaved change. A failed write is logged and retried on the next change. */
export function saveStateDebounced(state: HostState, delayMs = STATE_DEBOUNCE_MS): void {
  pending = { state, path: hostStatePath() };
  timer ??= setTimeout(() => {
    try {
      flushState();
    } catch (err) {
      hostLog(`save state failed: ${msg(err)}`);
    }
  }, delayMs);
}

/** Writes any pending debounced state now (call on shutdown). A failed write keeps it pending for the next flush. */
export function flushState(): void {
  clearTimeout(timer);
  timer = undefined;
  const s = pending;
  if (!s) return;
  saveState(s.state, s.path);
  pending = null;
}

/** Pid recorded in host.pid; null when missing or unreadable (an unreadable file is stale). */
export function readPid(): number | null {
  const n = Number((readOrNull(hostPidPath()) ?? "").trim());
  return Number.isInteger(n) && n > 1 ? n : null;
}

export const writePid = (pid: number) => writeAtomic(hostPidPath(), `${pid}\n`);

/** Removes host.pid only if it still names `pid`. */
export function removePidIf(pid: number): void {
  if (readPid() === pid) rmSync(hostPidPath(), { force: true });
}

/**
 * Appends one timestamped line to host.log (0600), rotating at LOG_ROTATE_BYTES. Never throws: most catch paths log,
 * so a full disk must not turn the first error into a host crash; a failed line goes to stderr and is dropped.
 * Rotation copies then truncates in place: the host's own stdout/stderr are an O_APPEND fd on host.log (`spawnHost`),
 * and a rename would leave them writing into host.log.1 (then a deleted file after the next rotation).
 * Never pass prompt text or tool input. `error:` lines also become a problem item of the work log.
 */
export function hostLog(line: string): void {
  if (/(^|\s)error:/.test(line)) noteProblem(line);
  const text = `${new Date().toISOString()} ${line}\n`;
  try {
    ensureHostDir();
    const path = hostLogPath();
    if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) > LOG_ROTATE_BYTES) {
      copyFileSync(path, `${path}.1`);
      chmodSync(`${path}.1`, FILE_MODE);
      truncateSync(path, 0);
    }
    appendFileSync(path, text, { mode: FILE_MODE });
  } catch (err) {
    console.error(`host log write failed (${msg(err)}); dropped: ${text.trimEnd()}`);
  }
}

/** The most useful recent host.log line: the last `error:` line in the tail, else the last non-empty line; "" when none. */
export function logTail(): string {
  let fd: number;
  try {
    fd = openSync(hostLogPath(), "r");
  } catch (err) {
    if (isEnoent(err)) return "";
    throw new Error(`read host log: ${msg(err)}`, { cause: err });
  }
  try {
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(TAIL_BYTES, size));
    readSync(fd, buf, 0, buf.length, size - buf.length);
    const lines = buf.toString("utf8").split("\n").map((l) => l.trim()).filter(Boolean);
    const line = lines.findLast((l) => /(^|\s)error:/.test(l)) ?? lines.at(-1) ?? "";
    return line.slice(0, TAIL_LINE_MAX);
  } finally {
    closeSync(fd);
  }
}

/** Recent host spawn times (ISO), newest last. A broken file reads as none (logged): it must never block auto-start for good. */
export function readStarts(): string[] {
  const text = readOrNull(hostStartsPath());
  if (text === null) return [];
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
  } catch (err) {
    hostLog(`invalid JSON in ${hostStartsPath()}, starting the restart count over: ${msg(err)}`);
    return [];
  }
}

export const writeStarts = (starts: string[]) => writeAtomic(hostStartsPath(), `${JSON.stringify(starts)}\n`);

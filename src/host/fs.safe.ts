import type { Subprocess } from "bun";
import { parse, resolve, sep } from "node:path";
import { neverLookUp } from "../storage/path.real.ts";
import { helperMain, type FsEntry, type FsInfo, type FsOp, type HelperReply } from "./fs.safe.helper.ts";

// The only way host and server code touch a path they do not control (docs/decisions/2026-12-16-host-fs-never-blocks.md).
// A blocked syscall cannot be taken back from a thread, so the calls run in one long-lived helper *process*, not a Worker:
// Worker.terminate() is experimental in Bun and only stops JS at a safe point, so a worker stuck in a syscall keeps a host
// thread forever and can hold up the host's own exit. A helper process is killed (SIGKILL), unref'd and replaced; even
// one the kernel cannot kill yet never touches the host's main thread. The helper answers in order, so the oldest open
// request is the one it is working on; when that one passes FS_SAFE_TIMEOUT_MS its path counts as unavailable for
// UNAVAILABLE_TTL_MS, the helper is replaced, and the requests queued behind it go to the new one. Calls lost to a helper
// crash are retried once; a helper that dies right after its start is restarted only after a growing wait.

export type { FsEntry, FsInfo, FsKind } from "./fs.safe.helper.ts";

/** Longest one call may run in the helper before its path counts as unavailable. */
export const FS_SAFE_TIMEOUT_MS = 2_000;
/** How long a path that timed out (and every path below it) answers unavailable without being tried again. */
export const UNAVAILABLE_TTL_MS = 60_000;

/** Why a call gave no value: gone (ENOENT, ENOTDIR), refused (EACCES, EPERM), or anything else, a timeout included. */
export type FsReason = "unavailable" | "missing" | "denied";
/** A call's answer; `code` is the errno code when the helper had one. */
export type FsResult<T> = { ok: true; value: T } | { ok: false; reason: FsReason; code?: string };

/** A helper that dies sooner than this after its start counts as crashing at start, and the next start waits. */
const HELPER_MIN_LIFE_MS = 1_000;
const RESPAWN_FIRST_MS = 1_000;
const RESPAWN_MAX_MS = 30_000;

interface Pending { id: number; op: FsOp; path: string; done: (r: FsResult<unknown>) => void; retried?: boolean }

const HELPER_SOURCE = `(${String(helperMain)})()`;
let source = HELPER_SOURCE;
let timeoutMs = FS_SAFE_TIMEOUT_MS;
let helper: Subprocess | null = null;
/** Sent to the current helper and not answered yet, oldest first: queue[0] is what it is doing now. */
let queue: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let nextId = 1;
/** Path to the time its unavailable answer ends. */
const stuck = new Map<string, number>();
let startedAt = 0;
/** Current wait before a helper start (0: none) and the time a start is allowed again. */
let respawnDelay = 0;
let respawnAt = 0;

const UNAVAILABLE = { ok: false, reason: "unavailable" } as const;
const HELPER_DOWN = { ok: false, reason: "unavailable", code: "EHELPER" } as const;

function reasonOf(code: string): FsReason {
  if (code === "ENOENT" || code === "ENOTDIR") return "missing";
  if (code === "EACCES" || code === "EPERM") return "denied";
  return "unavailable";
}

function isStuck(path: string, now = Date.now()): boolean {
  for (const [p, until] of stuck) {
    if (until <= now) stuck.delete(p);
    else if (path === p || path.startsWith(p.endsWith(sep) ? p : p + sep)) return true;
  }
  return false;
}

function armTimer(): void {
  if (timer) clearTimeout(timer);
  timer = queue.length ? setTimeout(onTimeout, timeoutMs) : null;
}

function onReply(msg: HelperReply, from: Subprocess): void {
  if (from !== helper) return; // a replaced helper that finished late: its requests were already answered or re-sent
  const at = queue.findIndex((r) => r.id === msg.id);
  if (at < 0) return;
  const [r] = queue.splice(at, 1);
  armTimer();
  r!.done(msg.ok ? { ok: true, value: msg.value } : { ok: false, reason: reasonOf(msg.code), code: msg.code });
}

/** Ends the current helper without waiting for it; it may sit in a syscall the kernel finishes later. */
function dropHelper(): void {
  const h = helper;
  helper = null;
  if (timer) clearTimeout(timer);
  timer = null;
  if (h && h.exitCode === null && h.signalCode === null) h.kill("SIGKILL");
}

/** A path whose call passed the timeout (not one refused up front or served from the cache). */
export interface UnavailableEvent { path: string; at: number }
const listeners = new Set<(e: UnavailableEvent) => void>();

/** Calls `fn` each time a call times out (a macOS privacy prompt, a dead mount); returns the way to stop. */
export function onUnavailable(fn: (e: UnavailableEvent) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

function onTimeout(): void {
  const head = queue.shift();
  const rest = queue;
  queue = [];
  dropHelper();
  if (head) {
    stuck.set(head.path, Date.now() + UNAVAILABLE_TTL_MS);
    console.warn(`fs.safe: ${head.op} took over ${timeoutMs} ms, path unavailable for ${UNAVAILABLE_TTL_MS / 1000} s: ${head.path}`);
    for (const fn of listeners) {
      try {
        fn({ path: head.path, at: Date.now() });
      } catch (err) {
        console.error(`fs.safe: unavailable listener failed for ${head.path}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    head.done(UNAVAILABLE);
  }
  for (const r of rest) dispatch(r);
}

/** A helper that could not start, or died within HELPER_MIN_LIFE_MS: wait longer before the next start (1 s doubling to 30 s). */
function backOff(): void {
  respawnDelay = Math.min(respawnDelay ? respawnDelay * 2 : RESPAWN_FIRST_MS, RESPAWN_MAX_MS);
  respawnAt = Date.now() + respawnDelay;
}

function onExit(h: Subprocess): void {
  if (h !== helper) return; // killed by us
  const lost = queue;
  queue = [];
  dropHelper();
  if (Date.now() - startedAt < HELPER_MIN_LIFE_MS) backOff();
  else respawnDelay = 0;
  // Ended from outside with nothing waiting is a normal stop (the host shutting down), not something to tell anyone about.
  const stopped = (h.signalCode === "SIGTERM" || h.signalCode === "SIGINT") && lost.length === 0;
  if (!stopped) console.warn(`fs.safe: helper exited (code ${h.exitCode}, signal ${h.signalCode}); ${lost.length} call(s) retried once`);
  // The call it was working on (the head) goes last: if that call crashed it, the others are answered first.
  for (const r of [...lost.slice(1), ...lost.slice(0, 1)]) {
    if (r.retried) r.done(HELPER_DOWN);
    else dispatch({ ...r, retried: true }); // it may only have queued behind the call that crashed it
  }
}

function startHelper(): Subprocess {
  // A bare environment: the helper needs no secrets or settings, and BUN_BE_BUN makes a compiled claude-manager binary run
  // `-e` as the bun CLI would. Windows needs SystemRoot to start a process at all. It runs from the root folder, so it
  // never keeps a project folder busy.
  const env: Record<string, string> = { BUN_BE_BUN: "1", ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
  const h: Subprocess = Bun.spawn([process.execPath, "-e", source], {
    env, cwd: parse(process.cwd()).root, stdio: ["ignore", "ignore", "inherit"], serialization: "json",
    ipc: (msg: HelperReply) => onReply(msg, h),
    onExit: (p) => onExit(p as Subprocess),
  });
  h.unref();
  startedAt = Date.now();
  return h;
}

function dispatch(r: Pending): void {
  if (isStuck(r.path)) return r.done(UNAVAILABLE);
  if (!helper && Date.now() < respawnAt) return r.done(HELPER_DOWN);
  try {
    helper ??= startHelper();
    queue.push(r);
    helper.send({ id: r.id, op: r.op, path: r.path });
  } catch (err) {
    queue = queue.filter((q) => q !== r);
    if (!helper) backOff();
    console.error(`fs.safe: ${r.op} ${r.path}: helper unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return r.done(HELPER_DOWN);
  }
  if (queue.length === 1) armTimer();
}

function call<T>(op: FsOp, path: string): Promise<FsResult<T>> {
  const p = resolve(path);
  if (neverLookUp(p)) return Promise.resolve(UNAVAILABLE); // a privacy prompt nobody can answer, or an autofs mount
  return new Promise((done) => dispatch({ id: nextId++, op, path: p, done: done as (r: FsResult<unknown>) => void }));
}

/** lstat of `path` (a symlink is reported as "link"). */
export const safeLstat = (path: string) => call<FsInfo>("lstat", path);
/** stat of `path` (symlinks followed). */
export const safeStat = (path: string) => call<FsInfo>("stat", path);
/** Device and inode of `path` (symlinks followed): the same for every spelling of one folder. */
export const safeIdentity = (path: string) => call<string>("identity", path);
/** The target of the symlink `path`. */
export const safeReadlink = (path: string) => call<string>("readlink", path);
/** The entries of the folder `path`, unsorted. */
export const safeReaddir = (path: string) => call<FsEntry[]>("readdir", path);
/** The canonical path of `path`, symlinks followed, found with lstat/readlink only. */
export const safeRealpath = (path: string) => call<string>("realpath", path);

/** The text of the plain file `path` (at most 1 MB; a link, FIFO or bigger file answers unavailable). */
export const safeRead = (path: string) => call<string>("read", path);

/** True when `path` exists (symlinks followed), false when it is missing; other failures as they are. */
export async function safeExists(path: string): Promise<FsResult<boolean>> {
  const r = await call<boolean>("exists", path);
  return !r.ok && r.reason === "missing" ? { ok: true, value: false } : r;
}

/** Stops the helper and forgets timed-out paths; tests may swap the timeout or the helper program (null: defaults). */
export function resetFsSafe(o: { timeoutMs?: number; source?: string } = {}): void {
  const lost = queue;
  queue = [];
  dropHelper();
  for (const r of lost) r.done(UNAVAILABLE);
  stuck.clear();
  respawnDelay = 0;
  respawnAt = 0;
  timeoutMs = o.timeoutMs ?? FS_SAFE_TIMEOUT_MS;
  source = o.source ?? HELPER_SOURCE;
}

import { chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { pidAlive, readSnapshot, sameFile } from "../storage/file.lock.owner.ts";
import { updateLockHeld } from "./update.lock.ts";
import { writeStateFile, type UpdateProgress } from "./update.progress.ts";
import { downloadVerified, expectedSha, releaseVersion, type ReleaseSource } from "./update.service.ts";

// A release downloaded ahead (docs/plans/small-updates.md, part B): the dashboard's tick prepares it, installRelease uses
// it. The file is never trusted for being there: its sha256 is checked against a freshly fetched SHA256SUMS at use.
// One lock covers preparing and installing, so there is never a second download of the same release. Whoever holds it
// keeps touching the lock file: a holder that shows no sign of life is taken over, even when its pid looks alive.

const DIR_MODE = 0o700;
/** A preparation or lock holder without a sign of life (or a download without a new byte) this long is dead. */
export const SILENT_MS = 2 * 60_000;
const BEAT_MS = 5_000;
const POLL_MS = 500;
const WRITE_MS = 500;
const HOUR_MS = 60 * 60_000;
/** Wait after the 1st, 2nd, and every later failure to prepare the same release. */
const RETRY_AFTER_MS = [HOUR_MS, 6 * HOUR_MS, 24 * HOUR_MS];

export const preparedDir = () => join(appDir(), "updates");
export const prepareLockPath = () => join(preparedDir(), "prepare.lock");
const statusPath = () => join(preparedDir(), "prepare.json");

/** Where the downloaded `asset` of release `tag` is kept; `tag` must be a plain version tag (it becomes a file name). */
export function preparedPath(tag: string, asset: string): string {
  if (tag !== tag.trim() || !releaseVersion(tag)) throw new CliError(`not a release tag to prepare: ${tag}`);
  return join(preparedDir(), `${asset}-${tag}`);
}

/** How often preparing this version failed, and when it last did. */
interface Failures { count: number; at: number }

interface PrepareStatus {
  version: string;
  file: string;
  state: "downloading" | "ready" | "failed";
  done: number;
  /** Bytes this download fetches; null until known. */
  total: number | null;
  error?: string;
  pid: number;
  /** Last sign of life of the preparing process. */
  at: number;
  /** Last time the download advanced. */
  moved: number;
  failures?: Failures;
}

/** What the update card shows. */
export interface PreparedView { version: string; state: PrepareStatus["state"]; total: number | null; error?: string }

/** Test seams. */
export interface PrepareOptions { now?: () => number; beatMs?: number; write?: (path: string, text: string) => void }
export interface ObtainOptions { now?: () => number; copy?: (from: string, to: string) => void }

/** A regular file, not a symlink or anything else. */
function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error(`checking the prepared update ${path} failed: ${(err as Error).message}`, { cause: err });
  }
}

function readStatus(): PrepareStatus | null {
  try {
    return JSON.parse(readFileSync(statusPath(), "utf8")) as PrepareStatus;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`update: ignoring unreadable ${statusPath()}: ${(err as Error).message}`);
    return null;
  }
}

/** The preparation as the card may show it; null when there is none, its process died or went silent, or its file is gone. */
export function preparedView(now: number = Date.now()): PreparedView | null {
  const s = readStatus();
  if (!s || (s.state === "downloading" && (!pidAlive(s.pid) || !(now - s.at <= SILENT_MS)))) return null;
  if (s.state === "ready" && !isRegularFile(join(preparedDir(), s.file))) return null;
  return { version: s.version, state: s.state, total: s.total, ...(s.error ? { error: s.error } : {}) };
}

/** Removes downloaded files, keeping `keep` (a file name), the status and the locks. An entry that stays is logged. */
function clearPrepared(keep?: string): void {
  let names: string[];
  try {
    names = readdirSync(preparedDir());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error(`listing ${preparedDir()} failed: ${(err as Error).message}`, { cause: err });
  }
  for (const n of names) {
    if (n === keep || n.startsWith("prepare.")) continue;
    try {
      rmSync(join(preparedDir(), n), { recursive: true, force: true });
    } catch (err) {
      console.error(`update: could not remove the old download ${join(preparedDir(), n)}: ${(err as Error).message}`);
    }
  }
}

/** After a successful install the download is of no more use. A failure to remove it is logged, never fails the update. */
export function dropPrepared(): void {
  try {
    clearPrepared();
    rmSync(statusPath(), { force: true });
  } catch (err) {
    console.error(`update: could not remove the prepared download: ${(err as Error).message}`);
  }
}

function ensureDir(): void {
  mkdirSync(preparedDir(), { recursive: true, mode: DIR_MODE });
  chmodSync(preparedDir(), DIR_MODE);
}

/** Removes the lock of a holder that went silent, or whose download stopped advancing; withFileLock only breaks dead pids. */
async function takeOverSilent(now: number, log: (line: string) => void): Promise<void> {
  const lock = await readSnapshot(prepareLockPath());
  if (!lock) return;
  const s = readStatus();
  const stalled = s?.state === "downloading" && s.pid === lock.owner?.pid && now - s.moved > SILENT_MS;
  if (!stalled && now - lock.mtimeMs <= SILENT_MS) return;
  const again = await readSnapshot(prepareLockPath());
  if (!again || !sameFile(lock, again)) return; // released, re-taken or alive after all
  log(`update: the download by pid ${lock.owner?.pid ?? "unknown"} gives no sign of life; taking over`);
  rmSync(prepareLockPath(), { force: true });
}

/** Runs `fn` (under the lock) while touching the lock file, and calls `also` with each beat. */
async function beating<T>(now: () => number, beatMs: number, fn: () => Promise<T>, also?: () => void): Promise<T> {
  const beat = () => {
    try {
      const t = new Date(now());
      utimesSync(prepareLockPath(), t, t);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`update: could not touch ${prepareLockPath()}: ${(err as Error).message}`);
    }
    also?.();
  };
  beat();
  const timer = setInterval(beat, beatMs);
  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}

/** Records the download's size and progress for the card (and for an install that waits on it). */
function statusSink(status: PrepareStatus, now: () => number, write: () => void): UpdateProgress {
  let last = 0;
  return {
    step: () => {},
    download: (done, total) => {
      const resized = total !== status.total;
      if (resized || done !== status.done) status.moved = now();
      status.done = done;
      status.total = total;
      if (!resized && now() - last < WRITE_MS) return;
      last = now();
      write();
    },
    endDownload: () => {},
  };
}

/** Failures that prepare.json could not take (a full disk), by prepared file, so the backoff holds anyway. */
const unwritten = new Map<string, Failures>();

/**
 * Downloads release `tag` ahead (the small way when `base`, the installed binary, allows it). Does nothing while another
 * preparation or an install is at work, or while a failed release waits out its backoff. A failed download is recorded
 * for the card and logged. A status that cannot be written is logged and never fails the download.
 */
export async function prepareRelease(tag: string, asset: string, base: string, src?: ReleaseSource, log: (line: string) => void = console.error, opts: PrepareOptions = {}): Promise<void> {
  const now = opts.now ?? Date.now;
  const final = preparedPath(tag, asset);
  const name = `${asset}-${tag}`;
  const version = releaseVersion(tag)!;
  ensureDir();
  await takeOverSilent(now(), log);
  try {
    await withFileLock(prepareLockPath(), async () => {
      clearPrepared(name);
      const before = readStatus();
      const prior = unwritten.get(final) ?? (before?.version === version ? before.failures : undefined);
      const status: PrepareStatus = { version, file: name, state: "downloading", done: 0, total: null, pid: process.pid, at: now(), moved: now() };
      let warned = false;
      const write = (patch: Partial<PrepareStatus> = {}): boolean => {
        Object.assign(status, patch, { at: now() });
        try {
          (opts.write ?? writeStateFile)(statusPath(), JSON.stringify(status));
          return true;
        } catch (err) {
          if (!warned) log(`update: could not write ${statusPath()} while preparing ${tag}: ${(err as Error).message}`);
          warned = true;
          return false;
        }
      };
      // Only a verified download is ever renamed to this name, and use checks it again: never fetch it twice.
      if (isRegularFile(final)) {
        if (before?.state !== "ready" || before.file !== name) write({ state: "ready" });
        return;
      }
      if (prior && now() - prior.at < RETRY_AFTER_MS[Math.min(prior.count, RETRY_AFTER_MS.length) - 1]!) return;
      status.failures = prior;
      // The random part keeps a taken-over download of this very process off the new one's file.
      const tmp = `${final}.tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
      await beating(now, opts.beatMs ?? BEAT_MS, async () => {
        try {
          write();
          rmSync(final, { recursive: true, force: true });
          await downloadVerified(tag, asset, tmp, src, statusSink(status, now, write), base);
          chmodSync(tmp, 0o600);
          renameSync(tmp, final);
          unwritten.delete(final);
          write({ state: "ready", failures: undefined });
        } catch (err) {
          rmSync(tmp, { force: true });
          const error = (err as Error).message;
          log(`update: preparing ${asset} (${tag}) failed: ${error}`);
          const failures = { count: (prior?.count ?? 0) + 1, at: now() };
          if (write({ state: "failed", error, failures })) unwritten.delete(final);
          else unwritten.set(final, failures);
        }
      }, () => write());
    }, { timeoutMs: 0 });
  } catch (err) {
    if (!(err instanceof CliError && err.reason === "conflict")) throw err;
  }
}

/**
 * Copies the prepared file to `path` when it matches SHA256SUMS. A file that does not is deleted; one that could not be
 * copied or read (disk full, target not writable) is kept for the next try.
 */
async function usePrepared(tag: string, asset: string, path: string, src: ReleaseSource | undefined, copy: (from: string, to: string) => void): Promise<boolean> {
  const file = preparedPath(tag, asset);
  if (!isRegularFile(file)) {
    rmSync(file, { recursive: true, force: true }); // a symlink (the link only) or a folder: never used
    return false;
  }
  const want = await expectedSha(tag, asset, src);
  let got: string;
  try {
    // The copy is what gets hashed, so the bytes checked are the bytes installed.
    copy(file, path);
    const hasher = new Bun.CryptoHasher("sha256");
    for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
    got = hasher.digest("hex");
  } catch (err) {
    console.error(`update: could not copy the prepared ${file} to ${path}: ${(err as Error).message}; keeping it and downloading`);
    rmSync(path, { force: true });
    return false;
  }
  if (got === want) return true;
  console.error(`update: not using the prepared ${file}: it does not match SHA256SUMS; downloading it again`);
  rmSync(path, { force: true });
  rmSync(file, { force: true });
  return false;
}

/**
 * The verified release binary at `path`: the prepared one when it passes the check, else downloaded now. Waits for a
 * running preparation as long as it advances and holds its lock meanwhile. Trouble with the `updates/` folder itself
 * never fails the update: it is downloaded without it.
 */
export async function obtainRelease(tag: string, asset: string, path: string, src: ReleaseSource | undefined, ui: UpdateProgress | undefined, base: string, opts: ObtainOptions = {}): Promise<void> {
  const now = opts.now ?? Date.now;
  let downloading = false;
  let obtained = false;
  const download = () => downloadVerified(tag, asset, path, src, ui, base);
  const obtain = async () => {
    if (releaseVersion(tag)) {
      clearPrepared(`${asset}-${tag}`);
      if (await usePrepared(tag, asset, path, src, opts.copy ?? copyFileSync)) {
        obtained = true;
        return;
      }
    }
    downloading = true;
    await download();
    obtained = true;
  };
  try {
    ensureDir();
    if (ui && (await updateLockHeld(prepareLockPath()))) ui.step("Waiting for the download that is already running…");
    for (;;) {
      await takeOverSilent(now(), console.error);
      let held = false;
      try {
        await withFileLock(prepareLockPath(), () => { held = true; return beating(now, BEAT_MS, obtain); }, { timeoutMs: POLL_MS });
        return;
      } catch (err) {
        if (held || !(err instanceof CliError && err.reason === "conflict")) throw err;
      }
      const s = readStatus();
      if (s?.state === "downloading") ui?.download(s.done, s.total);
    }
  } catch (err) {
    if (obtained) {
      console.error(`update: ${asset} (${tag}) is downloaded, but tidying ${preparedDir()} failed: ${(err as Error).message}`);
      return;
    }
    if (downloading) throw err;
    console.error(`update: not using ${preparedDir()} for ${asset} (${tag}): ${(err as Error).message}; downloading it now`);
    await download();
  }
}

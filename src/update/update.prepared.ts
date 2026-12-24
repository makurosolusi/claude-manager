import { chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { updateLockHeld } from "./update.lock.ts";
import { writeStateFile, type UpdateProgress } from "./update.progress.ts";
import { downloadVerified, expectedSha, releaseVersion, type ReleaseSource } from "./update.service.ts";

// A release downloaded ahead (docs/plans/small-updates.md, part B): the dashboard's tick prepares it, installRelease uses
// it. The file is never trusted for being there: its sha256 is checked against a freshly fetched SHA256SUMS at use.
// One lock covers preparing and installing, so there is never a second download of the same release.

const DIR_MODE = 0o700;
/** How long an install waits for a running preparation before it downloads by itself. */
export const PREPARE_WAIT_MS = 15 * 60_000;
const POLL_MS = 500;
const WRITE_MS = 500;

export const preparedDir = () => join(appDir(), "updates");
export const prepareLockPath = () => join(preparedDir(), "prepare.lock");
const statusPath = () => join(preparedDir(), "prepare.json");

/** Where the downloaded `asset` of release `tag` is kept; `tag` must be a plain version tag (it becomes a file name). */
export function preparedPath(tag: string, asset: string): string {
  if (tag !== tag.trim() || !releaseVersion(tag)) throw new CliError(`not a release tag to prepare: ${tag}`);
  return join(preparedDir(), `${asset}-${tag}`);
}

interface PrepareStatus {
  version: string;
  file: string;
  state: "downloading" | "ready" | "failed";
  done: number;
  /** Bytes this download fetches; null until known. */
  total: number | null;
  error?: string;
  pid: number;
}

/** What the update card shows. */
export interface PreparedView { version: string; state: PrepareStatus["state"]; total: number | null; error?: string }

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

const writeStatus = (s: PrepareStatus) => writeStateFile(statusPath(), JSON.stringify(s));

/** The preparation as the card may show it; null when there is none, its process died, or its file is gone. */
export function preparedView(): PreparedView | null {
  const s = readStatus();
  if (!s || (s.state === "downloading" && !pidAlive(s.pid))) return null;
  if (s.state === "ready" && !isRegularFile(join(preparedDir(), s.file))) return null;
  return { version: s.version, state: s.state, total: s.total, ...(s.error ? { error: s.error } : {}) };
}

/** Removes downloaded files and the status, keeping `keep` (a file name) and the locks. */
function clearPrepared(keep?: string): void {
  let names: string[];
  try {
    names = readdirSync(preparedDir());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error(`listing ${preparedDir()} failed: ${(err as Error).message}`, { cause: err });
  }
  for (const n of names) if (n !== keep && !n.startsWith("prepare.")) rmSync(join(preparedDir(), n), { recursive: true, force: true });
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

/** Records the download's size and progress for the card (and for an install that waits on it). */
function statusSink(status: PrepareStatus): UpdateProgress {
  let last = 0;
  return {
    step: () => {},
    download: (done, total) => {
      const resized = total !== status.total;
      status.done = done;
      status.total = total;
      if (!resized && Date.now() - last < WRITE_MS) return;
      last = Date.now();
      writeStatus(status);
    },
    endDownload: () => {},
  };
}

/**
 * Downloads release `tag` ahead (the small way when `base`, the installed binary, allows it). Does nothing while another
 * preparation or an install holds the lock. A failed download is recorded for the card and logged; the next call retries.
 */
export async function prepareRelease(tag: string, asset: string, base: string, src?: ReleaseSource, log: (line: string) => void = console.error): Promise<void> {
  const final = preparedPath(tag, asset);
  const name = `${asset}-${tag}`;
  ensureDir();
  try {
    await withFileLock(prepareLockPath(), async () => {
      clearPrepared(name);
      const status: PrepareStatus = { version: releaseVersion(tag)!, file: name, state: "downloading", done: 0, total: null, pid: process.pid };
      const before = readStatus();
      if (before?.state === "ready" && before.file === name && isRegularFile(final)) return;
      const tmp = `${final}.tmp-${process.pid}`;
      try {
        writeStatus(status);
        rmSync(final, { recursive: true, force: true });
        await downloadVerified(tag, asset, tmp, src, statusSink(status), base);
        chmodSync(tmp, 0o600);
        renameSync(tmp, final);
        writeStatus({ ...status, state: "ready" });
      } catch (err) {
        rmSync(tmp, { force: true });
        const error = (err as Error).message;
        log(`update: preparing ${asset} (${tag}) failed: ${error}`);
        writeStatus({ ...status, state: "failed", error });
      }
    }, { timeoutMs: 0 });
  } catch (err) {
    if (!(err instanceof CliError && err.reason === "conflict")) throw err;
  }
}

/** Copies the prepared file to `path` when it matches SHA256SUMS; a file that does not is deleted. */
async function usePrepared(tag: string, asset: string, path: string, src?: ReleaseSource): Promise<boolean> {
  const file = preparedPath(tag, asset);
  if (!isRegularFile(file)) {
    rmSync(file, { recursive: true, force: true }); // a symlink (the link only) or a folder: never used
    return false;
  }
  const want = await expectedSha(tag, asset, src);
  let why: string;
  try {
    // The copy is what gets hashed, so the bytes checked are the bytes installed.
    copyFileSync(file, path);
    const hasher = new Bun.CryptoHasher("sha256");
    for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
    if (hasher.digest("hex") === want) return true;
    why = "it does not match SHA256SUMS";
  } catch (err) {
    why = (err as Error).message;
  }
  console.error(`update: not using the prepared ${file}: ${why}; downloading it again`);
  rmSync(path, { force: true });
  rmSync(file, { force: true });
  return false;
}

/** While another process prepares, shows its download on `ui`; returns the stop function. */
async function followPreparation(ui?: UpdateProgress): Promise<() => void> {
  if (!ui || !(await updateLockHeld(prepareLockPath()))) return () => {};
  ui.step("Waiting for the download that is already running…");
  const timer = setInterval(() => {
    const s = readStatus();
    if (s?.state === "downloading") ui.download(s.done, s.total);
  }, POLL_MS);
  return () => clearInterval(timer);
}

/**
 * The verified release binary at `path`: the prepared one when it passes the check, else downloaded now. Waits for a
 * running preparation first and holds its lock meanwhile; after PREPARE_WAIT_MS it downloads without it.
 */
export async function obtainRelease(tag: string, asset: string, path: string, src: ReleaseSource | undefined, ui: UpdateProgress | undefined, base: string): Promise<void> {
  ensureDir();
  const obtain = async () => {
    if (releaseVersion(tag)) {
      clearPrepared(`${asset}-${tag}`);
      if (await usePrepared(tag, asset, path, src)) return;
    }
    await downloadVerified(tag, asset, path, src, ui, base);
  };
  const stop = await followPreparation(ui);
  let held = false;
  try {
    await withFileLock(prepareLockPath(), () => { held = true; stop(); return obtain(); }, { timeoutMs: PREPARE_WAIT_MS });
  } catch (err) {
    if (held || !(err instanceof CliError && err.reason === "conflict")) throw err;
    console.error(`update: the running preparation did not finish in ${PREPARE_WAIT_MS / 60_000} minutes; downloading ${asset} (${tag}) now`);
    await downloadVerified(tag, asset, path, src, ui, base);
  } finally {
    stop();
  }
}

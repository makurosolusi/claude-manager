// Fetches the pinned files, one download of a set at a time across processes, resumed and checked before they count.
import {
  closeSync, createReadStream, createWriteStream, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync,
  statSync, utimesSync, writeFileSync, writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { appDir } from "../../app.paths.ts";
import { freeDiskBytes } from "../../nodes/nodes.disk.ts";
import { filesOf, type LocalFile, type LocalSet } from "./local.pins.ts";

const MIN_FREE_BYTES = 1024 ** 3;
const STATE_EVERY_MS = 500;
const WAIT_POLL_MS = 200;
const BEAT_MS = 2_000;
/** A lock not touched for this long was left by a dead holder whose pid another process now has. */
const LOCK_SILENT_MS = 10 * 60_000;
const STALL_MS = 30_000;
const MAX_REDIRECTS = 5;
const STORED_RE = /^[0-9a-f]{16}-/;
const LIBRARY_RE = /^(sherpa-onnx\.node|.+\.dylib|.+\.so(\.\d+)*|.+\.dll)$/;
const TAR_BLOCK = 512;

export type FetchState = { state: "missing" | "fetching" | "ready" | "failed"; done: number; total: number; why?: string };

export interface EnsureOptions {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** Tests: their own files, which may come from http://127.0.0.1. */
  files?: LocalFile[];
  /** Tests: the free disk space. */
  freeBytes?: number;
}

/** The downloaded bytes are not the pinned ones, so they are thrown away. */
class WrongBytes extends Error {}

export const localFilesDir = () => join(appDir(), "speech", "local", "files");
const beside = (name: string) => join(dirname(localFilesDir()), name);
// The two listening sets share files, so they share the lock: "listen-en" locks as "listen".
const lockPath = (set: LocalSet) => beside(`${set.split("-")[0]}.lock`);
const statePath = (set: LocalSet) => beside(`${set}.state.json`);

function storedName(file: LocalFile): string {
  const [kind, value] = file.sum.split(":") as [string, string];
  const hex = kind === "sha512" ? Buffer.from(value, "base64").toString("hex") : value.toLowerCase();
  return `${hex.slice(0, 16)}-${file.name.replace(/\.gz$/, "")}`;
}
const storedPath = (file: LocalFile) => join(localFilesDir(), storedName(file));

/** Stored files are only ever renamed into place when complete; a plain one must also still have its size. */
function isStored(file: LocalFile): boolean {
  const st = statSync(storedPath(file), { throwIfNoEntry: false });
  if (!st) return false;
  if (file.unpack === "tgz") return st.isDirectory();
  return st.isFile() && (file.unpack === "gz" || st.size === file.bytes);
}

export function readyFiles(set: LocalSet, files: LocalFile[] = filesOf(set)): Record<string, string> | null {
  if (!files.length || !files.every(isStored)) return null;
  return Object.fromEntries(files.map((f) => [f.name, storedPath(f)]));
}

const sizeOf = (path: string) => statSync(path, { throwIfNoEntry: false })?.size ?? 0;
const totalOf = (files: LocalFile[]) => files.reduce((sum, f) => sum + f.bytes, 0);
const doneOf = (files: LocalFile[]) =>
  files.reduce((sum, f) => sum + (isStored(f) ? f.bytes : Math.min(sizeOf(`${storedPath(f)}.part`), f.bytes)), 0);

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`cannot read ${path}: ${(err as Error).message}`);
  }
}

function lockHeld(lock: string): boolean {
  const text = readText(lock);
  const st = statSync(lock, { throwIfNoEntry: false });
  if (text === null || !st) return false;
  if (Date.now() - st.mtimeMs > LOCK_SILENT_MS) return false;
  const pid = Number(text.split(" ")[0]);
  if (!Number.isInteger(pid) || pid <= 0) return Date.now() - st.mtimeMs < BEAT_MS * 2; // just made, not written yet
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function fetchState(set: LocalSet, files: LocalFile[] = filesOf(set)): FetchState {
  const total = totalOf(files);
  if (readyFiles(set, files)) return { state: "ready", done: total, total };
  const text = readText(statePath(set));
  let saved: FetchState | null = null;
  if (text !== null) {
    try {
      saved = JSON.parse(text) as FetchState;
    } catch {
      saved = null; // a damaged state file says nothing; the disk below does
    }
  }
  if (saved?.state === "failed") return saved;
  if (saved?.state === "fetching" && lockHeld(lockPath(set))) return saved;
  return { state: "missing", done: doneOf(files), total };
}

function writeState(set: LocalSet, state: FetchState): void {
  const tmp = `${statePath(set)}.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, statePath(set));
}

/** Takes the lock of a set, or returns null while a living process holds it. */
function takeLock(set: LocalSet): (() => void) | null {
  const lock = lockPath(set);
  const mine = `${process.pid} ${crypto.randomUUID()}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lock, mine, { flag: "wx" });
      const beat = setInterval(() => {
        if (readText(lock) !== mine) return;
        try {
          utimesSync(lock, new Date(), new Date());
        } catch (err) {
          // Gone since the read: nothing to keep alive. Anything else is a real fault.
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`cannot touch the ${set} lock: ${(err as Error).message}`);
        }
      }, BEAT_MS);
      return () => {
        clearInterval(beat);
        if (readText(lock) === mine) rmSync(lock, { force: true });
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw new Error(`cannot lock the ${set} files: ${(err as Error).message}`);
      const seen = readText(lock);
      // Re-read before removing: if the lock changed hands since, it is not the one we judged.
      if (lockHeld(lock) || readText(lock) !== seen) return null;
      rmSync(lock, { force: true });
    }
  }
  return null;
}

function allowed(url: string, tests: boolean): URL {
  const u = new URL(url);
  if (u.protocol === "https:" || (tests && u.protocol === "http:" && u.hostname === "127.0.0.1")) return u;
  throw new Error(`refusing ${u.protocol}//${u.host}, it is not https`);
}

async function request(url: string, from: number, signal: AbortSignal, tests: boolean): Promise<Response> {
  let at = allowed(url, tests);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const headers: Record<string, string> = { "accept-encoding": "identity" };
    if (from) headers.range = `bytes=${from}-`;
    const res = await fetch(at, { headers, signal, redirect: "manual", decompress: false });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!next) return res;
    await res.body?.cancel();
    at = allowed(new URL(next, at).href, tests);
  }
  throw new Error(`more than ${MAX_REDIRECTS} redirects`);
}

/** Brings `part` up to the pinned size, going on where an earlier call stopped. */
async function download(file: LocalFile, part: string, o: EnsureOptions, tick: (have: number) => void): Promise<void> {
  let have = sizeOf(part);
  if (have > file.bytes) have = 0;
  if (have === file.bytes) return;
  const stall = new AbortController();
  const timer = setTimeout(() => stall.abort(new Error(`no data for ${STALL_MS / 1000} s`)), STALL_MS);
  const signal = o.signal ? AbortSignal.any([o.signal, stall.signal]) : stall.signal;
  try {
    const res = await request(file.url, have, signal, !!o.files);
    const goesOn = res.status === 206 && have > 0 && !!res.headers.get("content-range")?.startsWith(`bytes ${have}-`);
    if (!goesOn) {
      if (res.status !== 200) {
        await res.body?.cancel();
        if (have) rmSync(part, { force: true }); // the server will not go on from here: the next call starts over
        throw new Error(`the server answered HTTP ${res.status}`);
      }
      have = 0;
    }
    const fd = openSync(part, have ? "a" : "w", 0o600);
    try {
      for await (const chunk of res.body!) {
        if (have + chunk.byteLength > file.bytes) throw new WrongBytes("the server sent more than the expected size");
        for (let at = 0; at < chunk.byteLength; ) at += writeSync(fd, chunk, at);
        have += chunk.byteLength;
        timer.refresh();
        tick(have);
      }
    } finally {
      closeSync(fd);
    }
    if (have < file.bytes) throw new Error(`the connection ended after ${have} of ${file.bytes} bytes`);
  } finally {
    clearTimeout(timer);
  }
}

async function verify(file: LocalFile, part: string): Promise<void> {
  const [kind, want] = file.sum.split(":") as ["sha256" | "sha512", string];
  if ((await hashOf(part, kind)) !== (kind === "sha512" ? want : want.toLowerCase())) throw new WrongBytes("the downloaded file is not the expected one");
}

const sumPath = (file: LocalFile) => `${storedPath(file)}.sum`;

async function hashOf(path: string, kind: "sha256" | "sha512"): Promise<string> {
  const hash = new Bun.CryptoHasher(kind);
  for await (const chunk of createReadStream(path)) hash.update(chunk as Uint8Array);
  return hash.digest(kind === "sha512" ? "base64" : "hex");
}

const measure = async (path: string) => `${sizeOf(path)}:${await hashOf(path, "sha256")}`;

/** Whether a stored model file is what was fetched. An unpacked one with no note of it can't be told, and counts as wrong. */
async function isRight(file: LocalFile): Promise<boolean> {
  const path = storedPath(file);
  if (file.unpack === "gz") return readText(sumPath(file)) === (await measure(path));
  const [kind, want] = file.sum.split(":") as ["sha256" | "sha512", string];
  return sizeOf(path) === file.bytes && (await hashOf(path, kind)) === (kind === "sha512" ? want : want.toLowerCase());
}

export type Repair = (set: LocalSet, only?: "unpacked") => Promise<Record<string, string> | null>;

/**
 * Removes the stored files of `set` that are wrong and fetches them again, once for each set and caller (one engine start);
 * wrong again after that throws. Null = nothing was wrong. "unpacked" looks only at the files noted by a `.sum`, which is cheap
 * enough before every load; all of them are looked at after a failed one. The engine's libraries are left as they are.
 */
export function createRepair(o: EnsureOptions = {}): Repair {
  const done = new Set<LocalSet>();
  return async (set, only) => {
    const wrong: LocalFile[] = [];
    for (const file of o.files ?? filesOf(set)) {
      if (file.unpack === "tgz" || (only && file.unpack !== "gz")) continue;
      if (statSync(storedPath(file), { throwIfNoEntry: false }) && !(await isRight(file))) wrong.push(file);
    }
    if (!wrong.length) return null;
    if (done.has(set)) throw new Error(`the ${set} files are wrong again after they were fetched anew: ${wrong.map((f) => f.name).join(", ")}`);
    done.add(set);
    for (const file of wrong) rmSync(storedPath(file), { force: true });
    return ensureFiles(set, o);
  };
}

/** Writes only the engine's libraries, by base name: no path from the archive is ever used. */
async function unpackLibraries(archive: string, dir: string): Promise<void> {
  const tar = Bun.gunzipSync(new Uint8Array(await Bun.file(archive).arrayBuffer()));
  const text = (from: number, length: number) => new TextDecoder().decode(tar.subarray(from, from + length)).split("\0")[0]!;
  mkdirSync(dir);
  let written = 0;
  for (let at = 0; at + TAR_BLOCK <= tar.length && tar[at]; ) {
    const size = parseInt(text(at + 124, 12).trim() || "0", 8);
    const type = text(at + 156, 1);
    const name = basename(text(at, 100).replaceAll("\\", "/"));
    const body = at + TAR_BLOCK;
    if (!Number.isInteger(size) || size < 0 || body + size > tar.length) throw new Error("the archive is damaged");
    if ((type === "" || type === "0") && LIBRARY_RE.test(name)) {
      writeFileSync(join(dir, name), tar.subarray(body, body + size), { mode: 0o755 });
      written++;
    }
    at = body + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
  }
  if (!written) throw new Error("the archive holds no library");
}

/** Turns a checked download into the stored file or folder, in one rename. */
async function place(file: LocalFile, part: string): Promise<void> {
  const target = storedPath(file);
  rmSync(target, { recursive: true, force: true }); // a damaged earlier one
  if (!file.unpack) return renameSync(part, target);
  const tmp = `${target}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  if (file.unpack === "gz") {
    await pipeline(createReadStream(part), createGunzip(), createWriteStream(tmp, { mode: 0o600 }));
    // The pins describe the download; what was unpacked from it is noted here, so a damaged one can be told apart later.
    writeFileSync(`${sumPath(file)}.tmp`, await measure(tmp));
    renameSync(`${sumPath(file)}.tmp`, sumPath(file)); // before the file itself, which so never stands without its note
  } else await unpackLibraries(part, tmp);
  renameSync(tmp, target);
  rmSync(part, { force: true });
}

async function fetchFile(file: LocalFile, o: EnsureOptions, tick: (have: number) => void): Promise<void> {
  const part = `${storedPath(file)}.part`;
  for (let attempt = 1; ; attempt++) {
    try {
      await download(file, part, o, tick);
      await verify(file, part);
      return await place(file, part);
    } catch (err) {
      if (!(err instanceof WrongBytes)) throw err;
      rmSync(part, { force: true });
      if (attempt === 2) throw err;
    }
  }
}

/** Removes stored files (and their leftovers) that no current pin names. */
function removeOldFiles(files: LocalFile[]): void {
  const current = [...files, ...filesOf("listen"), ...filesOf("listen-en"), ...filesOf("speak")].map(storedName);
  for (const name of readdirSync(localFilesDir())) {
    if (!STORED_RE.test(name) || current.includes(name.replace(/\.(part|tmp|sum)$/, ""))) continue;
    rmSync(join(localFilesDir(), name), { recursive: true, force: true });
  }
}

async function fetchMissing(set: LocalSet, files: LocalFile[], o: EnsureOptions): Promise<void> {
  const total = totalOf(files);
  let written = 0;
  const report = (done: number) => {
    o.onProgress?.(done, total);
    if (Date.now() - written < STATE_EVERY_MS) return;
    written = Date.now();
    writeState(set, { state: "fetching", done, total });
  };
  let current = "";
  try {
    report(doneOf(files));
    const free = o.freeBytes ?? freeDiskBytes(localFilesDir());
    if (free !== null && free < MIN_FREE_BYTES) throw new Error("less than 1 GB is free on this disk, so nothing was fetched");
    for (const file of files) {
      if (isStored(file)) continue;
      current = file.name;
      const others = doneOf(files.filter((f) => f !== file));
      await fetchFile(file, o, (have) => report(others + have));
      report(others + file.bytes);
    }
    writeState(set, { state: "ready", done: total, total });
  } catch (err) {
    if (o.signal?.aborted) {
      writeState(set, { state: "missing", done: doneOf(files), total });
      throw o.signal.reason;
    }
    const why = `Could not fetch ${current || "the speech files"}: ${(err as Error).message}.`;
    writeState(set, { state: "failed", done: doneOf(files), total, why });
    throw new Error(why, { cause: err });
  }
}

/** The record of a set's files, fetching what is missing; waits for another process that is already at it. */
export async function ensureFiles(set: LocalSet, o: EnsureOptions = {}): Promise<Record<string, string>> {
  const files = o.files ?? filesOf(set);
  if (!files.length) throw new Error(`there is no local voice for ${process.platform}-${process.arch}`);
  mkdirSync(localFilesDir(), { recursive: true });
  for (;;) {
    o.signal?.throwIfAborted();
    const ready = readyFiles(set, files);
    if (ready) return ready;
    const release = takeLock(set);
    if (release) {
      try {
        if (!readyFiles(set, files)) await fetchMissing(set, files, o);
        removeOldFiles(files);
      } finally {
        release();
      }
      continue;
    }
    const { done, total } = fetchState(set, files);
    o.onProgress?.(done, total);
    await Bun.sleep(WAIT_POLL_MS);
  }
}

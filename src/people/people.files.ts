import type { Database } from "bun:sqlite";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { CliError, type ErrorReason } from "../cli.error.ts";
import { ensureDir, fsyncDir } from "../host/vault.files.ts";
import { freeDiskBytes } from "../nodes/nodes.disk.ts";
import { cleanFileName, sha256Hex } from "../peers/peers.files.ts";
import { sniffImage } from "../workspace.image.ts";
import { newFileId, newFileKey } from "./people.crypto.ts";
import { peopleDir, refuseLink } from "./people.db.ts";
import { chunksOf, FILE_ID_RE } from "./people.wire.ts";
import { CHUNK_BYTES, FILE_KEEP_FREE_BYTES, FILE_MAX_BYTES, type FileHead, type FilePause, type FileState, type FileView, type PeopleErrorCode } from "./people.types.ts";

// Files of the people chat: <app dir>/people-chat/files/<id> (folder 0700, file 0600). The id is made here, also for a received file;
// its name, its id on the wire and its key live in the database only, so nothing from outside ever becomes a path.
// A row exists before its file and goes before it: a file without a row is a leftover and `sweepFiles` removes it. A chunk's bytes are
// on disk before its bit says so: a crash between the two makes the chunk "missing", it comes again and lands on the same place.

type Bytes = Uint8Array<ArrayBuffer>;
export type FreeBytes = (dir: string) => number | null;
/**
 * `uploading` is a staged file whose bytes are still being written. `have`: chunks the receiver has. `sent`: chunks given to the relay.
 * `report`: the `at` of the last progress report, made (receiving) or taken (sending).
 */
export interface FileRow {
  id: string; device: string | null; mine: number; wire: string; name: string; size: number; sha256: string; key: string | null; chunks: number;
  have: Uint8Array; sent: Uint8Array; thumb: string | null; picture: string | null; state: FileState | "uploading"; at: number; report: number; resends: number;
}

export const refuse = (code: PeopleErrorCode, message: string, reason: ErrorReason = "invalid"): CliError => new CliError(message, 1, reason, code);
const noFile = () => refuse("no-file", "This file is not here.", "not_found");
const diskFull = () => refuse("disk", "Less than 1 GB of disk space is free on this computer. Make some room, then try again.", "conflict");

export const filesDir = (dir = appDir()): string => join(peopleDir(dir), "files");
function safeDir(dir: string): string {
  const folder = filesDir(dir);
  refuseLink(peopleDir(dir));
  refuseLink(folder);
  return folder;
}
function pathOf(id: string, dir: string): string {
  if (!FILE_ID_RE.test(id)) throw noFile();
  return join(safeDir(dir), id);
}
const roomFor = (dir: string, free: FreeBytes): boolean => (free(peopleDir(dir)) ?? Infinity) >= FILE_KEEP_FREE_BYTES;

// ---------------------------------------------------------------- chunk maps, one bit per chunk

const mapOf = (chunks: number): Uint8Array => new Uint8Array(Math.ceil(chunks / 8));
const has = (map: Uint8Array, i: number): boolean => (map[i >> 3]! & (1 << (i & 7))) !== 0;
const set = (map: Uint8Array, i: number, on = true): void => void (on ? (map[i >> 3]! |= 1 << (i & 7)) : (map[i >> 3]! &= ~(1 << (i & 7))));
const indexes = (r: Pick<FileRow, "chunks">): number[] => Array.from({ length: r.chunks }, (_, i) => i);
const sizeOf = (r: Pick<FileRow, "size" | "chunks">, i: number): number => (i < r.chunks - 1 ? CHUNK_BYTES : r.size - CHUNK_BYTES * (r.chunks - 1));
const movedOf = (r: FileRow): number => indexes(r).reduce((sum, i) => sum + (has(r.have, i) ? sizeOf(r, i) : 0), 0);

/** The chunks the receiver still needs, as [first, last] pairs (the `have` control frame). */
export function missingOf(r: Pick<FileRow, "have" | "chunks">): [number, number][] {
  const out: [number, number][] = [];
  for (const i of indexes(r)) {
    if (has(r.have, i)) continue;
    const last = out.at(-1);
    if (last?.[1] === i - 1) last[1] = i;
    else out.push([i, i]);
  }
  return out;
}

// ---------------------------------------------------------------- rows

export const fileRow = (db: Database, id: string): FileRow | null => db.query("SELECT * FROM files WHERE id = ?").get(id) as FileRow | null;
/** The file a frame of `device` names; `mine`: one this side sends. */
export const fileOnWire = (db: Database, device: string, mine: boolean, wire: string): FileRow | null =>
  db.query("SELECT * FROM files WHERE device = ? AND mine = ? AND wire = ?").get(device, mine ? 1 : 0, wire) as FileRow | null;
/** Files on their way, oldest first: to send (`mine`) or being received. */
export const movingFiles = (db: Database, device: string, mine: boolean): FileRow[] =>
  db.query("SELECT * FROM files WHERE device = ? AND mine = ? AND state = 'moving' ORDER BY at, rowid").all(device, mine ? 1 : 0) as FileRow[];

const PROGRAM_RE = /\.(?:app|bat|bash|cmd|com|command|cpl|csh|deb|desktop|dll|dmg|exe|fish|gadget|hta|html?|iso|jar|jnlp|js|jse|ksh|lnk|mjs|msc|msi|msix|msp|php|pif|pkg|pl|ps1|psm1|py|pyw|rb|reg|rpm|run|scpt|scr|sct|sh|svg|terminal|tool|url|vb|vbe|vbs|webloc|workflow|wsf|wsh|xpi|zsh|docm|xlsm|pptm|apk|appimage)$/i;

export const fileView = (r: FileRow, pause: FilePause | null = null): FileView => ({
  id: r.id, name: r.name, size: r.size, state: r.state === "uploading" ? "staged" : r.state, moved: r.state === "done" ? r.size : movedOf(r),
  picture: r.picture !== null, program: PROGRAM_RE.test(r.name.replace(/[. ]+$/, "")), thumb: r.thumb, pause: r.state === "moving" ? pause : null,
});

// ---------------------------------------------------------------- bytes

/** Writes all of `bytes` at `pos` and syncs them. Never through a symlink; a new file gets 0600. */
function writeAt(path: string, bytes: Uint8Array, pos: number, dir: string): void {
  const folder = filesDir(dir);
  assertTestWriteSafe(path);
  try {
    ensureDir(folder);
    const isNew = !refuseLink(path);
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      if (!fstatSync(fd).isFile()) throw new Error("not a regular file");
      for (let done = 0; done < bytes.length; ) {
        const n = writeSync(fd, bytes, done, bytes.length - done, pos + done);
        if (n === 0) throw new Error("the disk took no more bytes");
        done += n;
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (isNew) fsyncDir(folder);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOSPC") throw diskFull();
    throw new Error(`write people chat file ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** `length` bytes from `pos`; null when the file is missing, not a plain file, or shorter. */
function readAt(path: string, pos: number, length: number): Bytes | null {
  if (!refuseLink(path)) return null;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!fstatSync(fd).isFile()) return null;
    const out = new Uint8Array(length);
    for (let done = 0; done < length; ) {
      const n = readSync(fd, out, done, length - done, pos + done);
      if (n === 0) return null;
      done += n;
    }
    return out;
  } finally {
    closeSync(fd);
  }
}

/** Removes the bytes of these files; their rows are gone (or say so) already. */
export function removeBytes(ids: readonly string[], dir = appDir()): void {
  for (const id of ids) rmSync(pathOf(id, dir), { force: true });
}

// ---------------------------------------------------------------- sending

/** Keeps an uploaded file until a message takes it. Refused: empty, over 10 MB, or less than 1 GB of free disk. */
export function stageFile(db: Database, rawName: string, bytes: Uint8Array, now: number, dir = appDir(), free: FreeBytes = freeDiskBytes): FileView {
  if (bytes.length === 0) throw refuse("empty", "This file is empty.");
  if (bytes.length > FILE_MAX_BYTES) throw refuse("too-big", `This file is ${Math.ceil(bytes.length / 1024 ** 2)} MB. The limit is ${FILE_MAX_BYTES / 1024 ** 2} MB.`);
  if (!roomFor(dir, free)) throw diskFull();
  const [id, chunks] = [newFileId(), chunksOf(bytes.length)];
  const path = pathOf(id, dir);
  db.query(`INSERT INTO files (id, mine, wire, name, size, sha256, key, chunks, have, sent, picture, state, at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?)`)
    .run(id, newFileId(), cleanFileName(rawName) || "file", bytes.length, sha256Hex(bytes), newFileKey(), chunks, mapOf(chunks), mapOf(chunks), sniffImage(bytes)?.mediaType ?? null, now);
  try {
    writeAt(path, bytes, 0, dir);
  } catch (err) {
    db.query("DELETE FROM files WHERE id = ?").run(id);
    rmSync(path, { force: true });
    throw err;
  }
  db.query("UPDATE files SET state = 'staged' WHERE id = ?").run(id);
  return fileView(fileRow(db, id)!);
}

/** What the message says about a file being sent. */
export const headOf = (r: FileRow): FileHead | null =>
  r.key === null ? null : { id: r.wire, name: r.name, size: r.size, sha256: r.sha256, key: r.key, chunks: r.chunks, ...(r.thumb ? { thumb: r.thumb } : {}) };

/** The next chunk to send of a moving file: not confirmed and not on its way. Null: nothing to send now. */
export const nextChunk = (r: FileRow): number | null => indexes(r).find((i) => !has(r.have, i) && !has(r.sent, i)) ?? null;
/** Chunks given to the relay and not confirmed yet. */
export const unconfirmed = (r: FileRow): number => indexes(r).filter((i) => has(r.sent, i) && !has(r.have, i)).length;

/** The bytes of one chunk of an own file; throws no-file when they are not there any more. */
export function readChunk(r: FileRow, index: number, dir = appDir()): Bytes {
  const bytes = index >= 0 && index < r.chunks ? readAt(pathOf(r.id, dir), index * CHUNK_BYTES, sizeOf(r, index)) : null;
  if (!bytes) throw noFile();
  return bytes;
}

/** Changes a file's row inside a write transaction, read anew: the server and the host both work on it. */
function change(db: Database, id: string, fn: (r: FileRow) => void): FileRow | null {
  return db.transaction(() => {
    const r = fileRow(db, id);
    if (!r) return null;
    fn(r);
    db.query("UPDATE files SET have = ?, sent = ?, state = ?, key = ?, picture = ?, report = ? WHERE id = ?").run(r.have, r.sent, r.state, r.key, r.picture, r.report, id);
    return r;
  }).immediate();
}

/** The relay took this chunk. */
export const chunkSent = (db: Database, id: string, index: number): void => void change(db, id, (r) => { if (index >= 0 && index < r.chunks) set(r.sent, index); });
/** Unconfirmed chunks go out again this often without any progress; then the file has failed. */
export const RESENDS_MAX = 5;
/**
 * Nothing was confirmed for long: every unconfirmed chunk is sent again. False after RESENDS_MAX times: then its message is `failed`
 * ("Not sent. Try again"), which stops the chunks. A report of the other side, or trying again, starts it anew.
 */
export function resendUnconfirmed(db: Database, id: string): boolean {
  return db.transaction(() => {
    const r = fileRow(db, id);
    if (r === null) return false;
    if (r.resends < RESENDS_MAX) return restartChunks(db, id, r.resends + 1), true;
    const m = db.query("UPDATE messages SET state = 'failed' WHERE device = ? AND mine = 1 AND file = ? AND gone = 0 RETURNING id").get(r.device, id) as { id: string } | null;
    if (m) db.query("DELETE FROM out WHERE device = ? AND id = ? AND kind = 'msg'").run(r.device, m.id);
    return false;
  }).immediate();
}
/** Forgets which chunks are on their way; the confirmed ones stay. */
export const restartChunks = (db: Database, id: string, resends = 0): void => void db.query("UPDATE files SET sent = have, resends = ? WHERE id = ? AND state = 'moving'").run(resends, id);

/**
 * Applies the receiver's report; one that is not newer than the last changes nothing. A chunk they had and lost is sent again. The relay
 * keeps the order, so a missing chunk below one they have was lost on the way and is sent again too. No chunk missing: done, and the key
 * is deleted.
 */
export function noteHave(db: Database, device: string, wire: string, at: number, missing: readonly (readonly [number, number])[]): FileRow | null {
  const row = fileOnWire(db, device, true, wire);
  if (row?.state !== "moving") return row;
  return change(db, row.id, (r) => {
    if (r.state !== "moving" || at <= r.report) return;
    r.report = at;
    const before = movedOf(r);
    // they know the file and want it: a message that had failed because of it goes on
    const revived = db.query("UPDATE messages SET state = 'delivered' WHERE device = ? AND mine = 1 AND file = ? AND state = 'failed' AND gone = 0").run(device, r.id).changes > 0;
    for (const i of indexes(r)) {
      const have = !missing.some(([a, b]) => i >= a && i <= b);
      if (!have && has(r.have, i)) set(r.sent, i, false);
      set(r.have, i, have);
    }
    const top = indexes(r).findLast((i) => has(r.have, i)) ?? -1;
    for (let i = 0; i < top; i++) if (!has(r.have, i)) set(r.sent, i, false);
    if (revived || movedOf(r) > before) db.query("UPDATE files SET resends = 0 WHERE id = ?").run(r.id);
    if (missing.length === 0) Object.assign(r, { state: "done", key: null });
  });
}

// ---------------------------------------------------------------- receiving

/** The row of a file another device announced, for `storeIncoming`'s transaction. Returns its id here; null when that wire id is taken. */
export function addIncomingFile(db: Database, device: string, f: FileHead, now: number, dir: string, free: FreeBytes): string | null {
  const id = newFileId();
  const r = db.query(`INSERT OR IGNORE INTO files (id, device, mine, wire, name, size, sha256, key, chunks, have, sent, thumb, state, at) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, device, f.id, f.name, f.size, f.sha256, f.key, f.chunks, mapOf(f.chunks), mapOf(0), f.thumb && sniffImage(new Uint8Array(Buffer.from(f.thumb, "base64"))) ? f.thumb : null, roomFor(dir, free) ? "moving" : "nospace", now);
  return r.changes === 1 ? id : null;
}

/** The time of the next report about a received file: always later than the last one. */
export function nextReport(db: Database, id: string, now: number): number {
  return change(db, id, (r) => { r.report = Math.max(now, r.report + 1); })?.report ?? now;
}

/**
 * Stores an opened chunk, in any order and as often as it comes. The last one checks the hash: `done`, or `broken` with its bytes
 * removed. With too little free disk the file waits (`nospace`). Null: no such file is being received.
 */
export function receiveChunk(db: Database, device: string, wire: string, index: number, bytes: Uint8Array, dir = appDir(), free: FreeBytes = freeDiskBytes): FileRow | null {
  const r = fileOnWire(db, device, false, wire);
  if (r?.state !== "moving" || !Number.isInteger(index) || index < 0 || index >= r.chunks || bytes.length !== sizeOf(r, index)) return null;
  if (has(r.have, index)) return r;
  if (!roomFor(dir, free)) return change(db, r.id, (x) => { if (x.state === "moving") x.state = "nospace"; });
  writeAt(pathOf(r.id, dir), bytes, index * CHUNK_BYTES, dir);
  const now = change(db, r.id, (x) => { if (x.state === "moving") set(x.have, index); });
  if (!now) removeBytes([r.id], dir); // its message was deleted meanwhile
  return now?.state === "moving" && missingOf(now).length === 0 ? finish(db, now, dir) : now;
}

function finish(db: Database, r: FileRow, dir: string): FileRow | null {
  const path = pathOf(r.id, dir);
  const bytes = lstatSync(path, { throwIfNoEntry: false })?.size === r.size ? readAt(path, 0, r.size) : null;
  const good = bytes !== null && sha256Hex(bytes) === r.sha256;
  const out = change(db, r.id, (x) => {
    if (x.state === "moving") Object.assign(x, good ? { state: "done", key: null, picture: sniffImage(bytes)?.mediaType ?? null } : { state: "broken", key: null, have: mapOf(x.chunks) });
  });
  if (!out || out.state === "broken") removeBytes([r.id], dir);
  return out;
}

/**
 * After a start and now and then: finishes files whose last chunk came just before a crash, forgets chunks whose bytes are gone, and
 * takes up files that waited for disk space. Returns what is still being received; tell each sender `missingOf` it.
 */
export function resumeFiles(db: Database, device: string, dir = appDir(), free: FreeBytes = freeDiskBytes): FileRow[] {
  if (roomFor(dir, free)) db.query("UPDATE files SET state = 'moving' WHERE device = ? AND mine = 0 AND state = 'nospace'").run(device);
  for (const r of movingFiles(db, device, false)) {
    const size = lstatSync(pathOf(r.id, dir), { throwIfNoEntry: false })?.size ?? 0;
    const lost = indexes(r).filter((i) => has(r.have, i) && i * CHUNK_BYTES + sizeOf(r, i) > size);
    if (lost.length) change(db, r.id, (x) => lost.forEach((i) => set(x.have, i, false)));
    else if (missingOf(r).length === 0) finish(db, r, dir);
  }
  return movingFiles(db, device, false);
}

/** The other side stopped this file: what came so far is removed; an own file stays readable here. */
export function applyCancel(db: Database, device: string, wire: string, dir = appDir()): void {
  for (const mine of [true, false]) {
    const r = fileOnWire(db, device, mine, wire);
    if (!r || !["moving", "nospace"].includes(r.state)) continue;
    change(db, r.id, (x) => Object.assign(x, { state: "cancelled", key: null }));
    if (!mine) removeBytes([r.id], dir);
  }
}

// ---------------------------------------------------------------- reading and leftovers

/** False for a file whose message was deleted here only, while the other side still receives it. */
const isShown = (db: Database, r: FileRow): boolean => r.device === null || db.query("SELECT 1 FROM messages WHERE device = ? AND file = ?").get(r.device, r.id) !== null;

/** A file for the owner: an own one at once, a received one when complete. `picture`: its image type by content, else null (download only). */
export function openFile(db: Database, id: string, dir = appDir()): { name: string; bytes: Bytes; picture: string | null } {
  const r = FILE_ID_RE.test(id) ? fileRow(db, id) : null;
  if (!r || r.state === "uploading" || r.state === "gone" || (!r.mine && r.state !== "done") || !isShown(db, r)) throw noFile();
  const bytes = readAt(pathOf(id, dir), 0, r.size);
  if (!bytes) {
    change(db, id, (x) => Object.assign(x, { state: "gone", key: null }));
    throw noFile();
  }
  return { name: r.name, bytes, picture: r.picture };
}

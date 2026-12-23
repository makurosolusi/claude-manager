import { closeSync, constants, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, rmSync, type Stats, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { ensureDir, fsyncDir, fsyncFile } from "../host/vault.files.ts";
import { freeDiskBytes } from "../nodes/nodes.disk.ts";
import { UUID_RE } from "./notes.assets.ts";
import { NOTE_ID_RE, NOTES_FILE_MODE } from "./notes.paths.ts";
import {
  REC_FIX_MAX, REC_IDLE_MS, REC_KEEP_FREE_BYTES, REC_MAX_MS, REC_PART_MAX_BYTES, REC_PAUSE_MAX_MS, REC_SEGMENTS_MAX, REC_STAGED_KEEP_MS, REC_START_FREE_BYTES,
  type RecBrief, type RecEnd, type RecErrorCode, type Recording, type RecordingVerbs, type RecPartResult, type RecSegment, type RecState,
} from "./notes.rec.types.ts";

// Recordings on disk: appDir()/recordings/<noteId>/ with rec.json and one file per segment (0001.webm, …); folders 0700, files 0600.
// The host is the only writer and every function here is synchronous, so two calls never interleave.
// Audio is never lost or doubled: the bytes are written and synced first, then rec.json (atomically) says they count. A crash between
// the two leaves bytes rec.json does not know; the next append cuts them off, and the browser, which got no answer, sends the part again.

/** Where a recording goes when it ends: `held` for a private or hidden project (nothing is sent before the owner's click), else `writing`. */
export type RecNext = "held" | "writing";
/** Asked with the recording's project at the moment it ends. */
export type NextOf = (project: string) => RecNext;
export type AfterEnd = Exclude<RecState, "recording" | "paused">;
/** Test seam: free bytes on the disk of a folder, null when unknown. */
export type FreeBytes = (dir: string) => number | null;

const REC_FILE = "rec.json";
const AUDIO_RE = /^\d{4}\.(?:webm|mp4)$/;
const MIME_RE = /^audio\/(webm|mp4)(?:; ?codecs=[\w.", -]{1,60})?$/;
const CUTS: readonly unknown[] = ["pause", "hard", "end"];
const NO_SPACE_LEFT = "ENOSPC";

const invalid = (msg: string) => new CliError(msg, 1, "invalid");
const refused = (msg: string, code: RecErrorCode) => new CliError(msg, 1, "conflict", code);
const isGone = (err: unknown) => (err as NodeJS.ErrnoException).code === "ENOENT";

export const recordingsRoot = (): string => join(appDir(), "recordings");
/** Parts on their way from the server to the host, inside the protected folder. */
export const recStagingDir = (): string => join(recordingsRoot(), ".staging");
export const isActive = (state: RecState): state is "recording" | "paused" => state === "recording" || state === "paused";
const msOf = (rec: Recording): number => rec.segs.reduce((sum, s) => sum + s.ms, 0);
export const secondsOf = (rec: Recording): number => Math.round(msOf(rec) / 1000);

/** lstat of `path`, null when it is not there. A symlink is refused: it could lead out of the recordings folder. */
function statNoLink(path: string): Stats | null {
  let st: Stats;
  try {
    st = lstatSync(path);
  } catch (err) {
    if (isGone(err)) return null;
    throw new Error(`check ${path}: ${(err as Error).message}`, { cause: err });
  }
  if (st.isSymbolicLink()) throw invalid("a recording path may not go through a symlink");
  return st;
}

/** The folder of note `note`'s recording; the id is one plain name and neither the folder nor the one above it is a link. */
function dirOf(note: string): string {
  if (typeof note !== "string" || !NOTE_ID_RE.test(note)) throw invalid("note: expected a note id");
  const dir = join(recordingsRoot(), note);
  statNoLink(recordingsRoot());
  statNoLink(dir);
  return dir;
}

const segPath = (note: string, seg: Pick<RecSegment, "n" | "mime">): string =>
  join(dirOf(note), `${String(seg.n).padStart(4, "0")}.${MIME_RE.exec(seg.mime)![1]}`);

/** True when `note` has a recording (the server asks this too; it reads no content). */
export const hasRecording = (note: string): boolean => NOTE_ID_RE.test(note) && statNoLink(join(dirOf(note), REC_FILE)) !== null;

/** The recording of `note`; 404 when it has none. */
export function readRecording(note: string): Recording {
  const path = join(dirOf(note), REC_FILE);
  if (!statNoLink(path)) throw new CliError(`no recording for note ${note}`, 1, "not_found");
  let rec: Recording;
  try {
    rec = JSON.parse(readFileSync(path, "utf8")) as Recording;
  } catch (err) {
    throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
  if (rec?.v !== 1 || rec.note !== note || !Array.isArray(rec.segs) || !rec.segs.every((s, i) => s.n === i + 1 && MIME_RE.test(s.mime))) throw new Error(`read ${path}: not a recording of note ${note}`);
  return rec;
}

/** Replaces rec.json in one step; its bytes and the rename are on disk when this returns. */
function save(rec: Recording): void {
  const dir = dirOf(rec.note);
  const tmp = join(dir, `.${REC_FILE}.tmp`); // one name: a leftover of a crash is overwritten, never collected
  try {
    rmSync(tmp, { force: true });
    writeFileSync(tmp, JSON.stringify(rec), { flag: "wx", mode: NOTES_FILE_MODE });
    fsyncFile(tmp);
    renameSync(tmp, join(dir, REC_FILE));
    fsyncDir(dir);
  } catch (err) {
    throw diskError(`write ${join(dir, REC_FILE)}`, err);
  }
}

function diskError(what: string, err: unknown): Error {
  if ((err as NodeJS.ErrnoException).code === NO_SPACE_LEFT) return refused("There is no space left on the disk. The recording goes on once there is space.", "rec-disk");
  return new Error(`${what}: ${(err as Error).message}`, { cause: err });
}

/** What was taken from each rec.json, by its path; `stamp` tells whether the file changed since. */
export type RecCache<T> = Map<string, { stamp: string; value: T }>;

/** What `take` makes of every recording, by note id. rec.json is read again only after it changed; one that can't be read goes to `onBad`. */
export function scanRecordings<T>(cache: RecCache<T>, take: (rec: Recording) => T, onBad: (note: string, err: Error) => void): Map<string, T> {
  const out = new Map<string, T>();
  const seen = new Set<string>();
  let names: string[];
  try {
    statNoLink(recordingsRoot());
    names = readdirSync(recordingsRoot());
  } catch (err) {
    if (isGone(err)) return out;
    throw err;
  }
  for (const note of names.filter((n) => NOTE_ID_RE.test(n))) {
    try {
      const path = join(dirOf(note), REC_FILE);
      const st = statNoLink(path);
      if (!st) continue; // the host died between making the folder and rec.json: there is no recording
      const stamp = `${st.ino}:${st.mtimeMs}:${st.size}`;
      let hit = cache.get(path);
      if (hit?.stamp !== stamp) {
        hit = { stamp, value: take(readRecording(note)) };
        cache.set(path, hit);
      }
      seen.add(path);
      out.set(note, hit.value);
    } catch (err) {
      onBad(note, err as Error);
    }
  }
  for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
  return out;
}

const briefs: RecCache<RecBrief> = new Map();
/** State and length of every recording by note id. */
export const listBriefs = (onBad: (note: string, err: Error) => void): Map<string, RecBrief> => scanRecordings(briefs, (rec) => ({ seconds: secondsOf(rec), state: rec.state }), onBad);

/** The recording that runs or is paused, or null. */
export function activeRecording(onBad: (note: string, err: Error) => void): Recording | null {
  for (const [note, b] of listBriefs(onBad)) if (isActive(b.state)) return readRecording(note);
  return null;
}
/** A recording that can't be read can't be the running one either: it neither blocks a new one nor stops it. */
const otherActive = (note: string): boolean => {
  const active = activeRecording(() => undefined);
  return active !== null && active.note !== note;
};

/** Throws what would refuse a start, before a note is made for it: 409 rec-active while a recording runs, rec-disk with too little free space. */
export function assertCanStart(free: FreeBytes = freeDiskBytes): void {
  if (activeRecording(() => undefined)) throw refused("Another recording is running. Finish it first.", "rec-active");
  statNoLink(recordingsRoot());
  ensureDir(recordingsRoot());
  const left = free(recordingsRoot());
  if (left !== null && left < REC_START_FREE_BYTES) throw refused("Less than 1 GB of disk space is free. Make some room, then start again.", "rec-disk");
}

/** Starts the recording of the (new) note `note`; refused as `assertCanStart` says, or when the note has one. */
export function startRecording(a: { note: string; project: string }, now: number, free: FreeBytes = freeDiskBytes): Recording {
  const dir = dirOf(a.note);
  assertCanStart(free);
  if (statNoLink(join(dir, REC_FILE))) throw new CliError(`note ${a.note} already has a recording`, 1, "conflict");
  ensureDir(dir);
  fsyncDir(recordingsRoot());
  const at = new Date(now).toISOString();
  const rec: Recording = {
    v: 1, note: a.note, project: a.project, state: "recording", startedAt: at, lastAt: at, endedAt: null, ended: null,
    segs: [], why: null, audio: "kept", overCap: false, trashedAt: null, summary: { state: "none", hash: null, usd: null },
  };
  save(rec);
  return rec;
}

/** For the server: keeps the bytes of one part for the host and returns their id (too big for the host socket). */
export function stagePart(bytes: Uint8Array): string {
  if (bytes.byteLength > REC_PART_MAX_BYTES) throw invalid(`part: over ${REC_PART_MAX_BYTES} bytes`);
  const id = crypto.randomUUID();
  const path = join(recStagingDir(), id);
  for (const dir of [recordingsRoot(), recStagingDir()]) {
    statNoLink(dir);
    ensureDir(dir);
  }
  try {
    writeFileSync(path, bytes, { flag: "wx", mode: NOTES_FILE_MODE });
  } catch (err) {
    rmSync(path, { force: true }); // half a part on a full disk
    throw diskError(`stage ${path}`, err);
  }
  return id;
}

/** Removes staged parts older than REC_STAGED_KEEP_MS; returns how many went. */
export function sweepStagedParts(now: number): number {
  let names: string[];
  try {
    for (const dir of [recordingsRoot(), recStagingDir()]) statNoLink(dir);
    names = readdirSync(recStagingDir());
  } catch (err) {
    if (isGone(err)) return 0;
    throw err;
  }
  const old = names.filter((x) => UUID_RE.test(x) && now - (lstatSync(join(recStagingDir(), x), { throwIfNoEntry: false })?.mtimeMs ?? now) > REC_STAGED_KEEP_MS);
  for (const name of old) rmSync(join(recStagingDir(), name), { force: true });
  return old.length;
}

/** The staged bytes, checked again: the host does not trust the staging folder. */
function stagedBytes(id: string): Uint8Array {
  statNoLink(recStagingDir());
  const path = join(recStagingDir(), id);
  const st = statNoLink(path);
  if (!st) throw new CliError(`no staged part ${id}`, 1, "not_found");
  if (!st.isFile() || st.size > REC_PART_MAX_BYTES) throw invalid(`part: expected a file of at most ${REC_PART_MAX_BYTES} bytes`);
  return readFileSync(path);
}

type PartArgs = RecordingVerbs["notes.rec.part"]["args"];

function checkPart(p: PartArgs): void {
  const int = (v: unknown, min: number, max: number) => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
  if (!int(p.seg, 1, REC_SEGMENTS_MAX)) throw invalid(`seg: expected 1 to ${REC_SEGMENTS_MAX}`);
  if (!int(p.part, 1, Number.MAX_SAFE_INTEGER)) throw invalid("part: expected a number from 1");
  if (!int(p.at, 0, Number.MAX_SAFE_INTEGER)) throw invalid("at: expected epoch milliseconds");
  if (!int(p.ms, 0, REC_MAX_MS)) throw invalid(`ms: expected 0 to ${REC_MAX_MS}`);
  if (p.cut !== undefined && !CUTS.includes(p.cut)) throw invalid('cut: expected "pause", "hard" or "end"');
  if (typeof p.mime !== "string" || !MIME_RE.test(p.mime)) throw invalid("mime: expected audio/webm or audio/mp4");
}

/** Writes `bytes` right after the `keep` bytes that count, cutting off whatever an unfinished write left there. Returns the new length. */
function appendAudio(path: string, keep: number, bytes: Uint8Array): number {
  try {
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), NOTES_FILE_MODE);
    try {
      let pos = Math.min(keep, fstatSync(fd).size);
      ftruncateSync(fd, pos);
      for (let done = 0; done < bytes.byteLength; ) {
        const n = writeSync(fd, bytes, done, bytes.byteLength - done, pos);
        if (n === 0) throw new Error("the disk took no more bytes");
        done += n;
        pos += n;
      }
      fsyncSync(fd);
      return pos;
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    throw diskError(`append to ${path}`, err);
  }
}

/** Closes what is open and leaves the active states. With no audio at all there is nothing to write: `ready`. */
function end(rec: Recording, why: RecEnd, next: RecNext, at: string): void {
  for (const s of rec.segs) {
    if (!s.closed) { s.closed = true; s.cut = "end"; }
    if (s.bytes === 0) s.state = "silent";
  }
  rec.state = rec.segs.some((s) => s.bytes > 0) ? next : "ready";
  rec.why = rec.state === "held" ? "private" : null;
  rec.ended = why;
  rec.endedAt = at;
}

/** A recording that ended only because its browser was silent (offline, paused for long) goes on when the browser is back. */
const canReopen = (rec: Recording): boolean => rec.ended === "idle" && rec.audio === "kept" && !otherActive(rec.note);
function reopen(rec: Recording): void {
  rec.state = "recording";
  rec.ended = rec.endedAt = rec.why = null;
  rec.summary.state = "none"; // `hash` stays: it still tells whether the owner changed the block in the note
}

/**
 * Adds one part. A part the host has already is ignored; a hole is refused with the part it expects. The part that reaches the time
 * limit, or leaves too little free disk, is stored and then ends the recording (`nextOf`: where it goes from there).
 */
export function appendPart(p: PartArgs, nextOf: NextOf, now: number, free: FreeBytes = freeDiskBytes): RecPartResult {
  if (typeof p.staged !== "string" || !UUID_RE.test(p.staged)) throw invalid("staged: expected the id of a staged part");
  try {
    checkPart(p);
    const rec = readRecording(p.note);
    const done = (repeated: boolean): RecPartResult => ({ ok: true, repeated, state: rec.state, ended: rec.ended, seconds: secondsOf(rec) });
    let seg = rec.segs[p.seg - 1];
    const same = seg?.at === p.at;
    if (seg && same && p.part <= seg.parts) return done(true);
    const active = isActive(rec.state);
    if (!active && !canReopen(rec)) return { ok: false, why: "over" };
    if (seg && !same) return { ok: false, why: "taken", expect: { seg: rec.segs.length + 1, part: 1 } };
    if (seg ? p.part !== seg.parts + 1 : p.seg !== rec.segs.length + 1 || p.part !== 1) {
      return { ok: false, why: "gap", expect: seg ? { seg: seg.n, part: seg.parts + 1 } : { seg: rec.segs.length + 1, part: 1 } };
    }
    const bytes = stagedBytes(p.staged);
    if (bytes.byteLength === 0 && p.cut === undefined) throw invalid("part: empty body");
    if (!seg) {
      seg = { n: p.seg, mime: p.mime, at: p.at, ms: 0, bytes: 0, parts: 0, closed: false, cut: null, state: "new", tries: 0, text: null, usd: null };
      rec.segs.push(seg);
    }
    seg.bytes = appendAudio(segPath(rec.note, seg), seg.bytes, bytes);
    seg.parts = p.part;
    seg.ms = Math.max(seg.ms, p.ms);
    // a segment the host closed at an idle end can still grow; its text then has to be written again
    Object.assign(seg, { closed: p.cut !== undefined, cut: p.cut ?? null, state: "new", tries: 0, text: null, usd: null } satisfies Partial<RecSegment>);
    delete seg.fixed; // it corrected the old text
    if (!active) reopen(rec);
    rec.lastAt = new Date(now).toISOString();
    const left = free(recordingsRoot());
    if (msOf(rec) >= REC_MAX_MS) end(rec, "limit", nextOf(rec.project), rec.lastAt);
    else if (left !== null && left < REC_KEEP_FREE_BYTES) end(rec, "disk", nextOf(rec.project), rec.lastAt);
    save(rec);
    return done(false);
  } finally {
    rmSync(join(recStagingDir(), p.staged), { force: true });
  }
}

/** Pauses or goes on. Late parts of the last segment are still taken while paused. 409 rec-over once it ended. */
export function setPaused(note: string, paused: boolean, now: number): Recording {
  const rec = readRecording(note);
  if (!isActive(rec.state)) {
    if (paused || !canReopen(rec)) throw refused("This recording has ended.", "rec-over");
    reopen(rec);
  }
  rec.state = paused ? "paused" : "recording";
  rec.lastAt = new Date(now).toISOString();
  save(rec);
  return rec;
}

/** The owner's Stop. Doing it twice changes nothing. */
export function finishRecording(note: string, nextOf: NextOf, now: number): Recording {
  const rec = readRecording(note);
  if (!isActive(rec.state)) return rec;
  end(rec, "owner", nextOf(rec.project),new Date(now).toISOString());
  save(rec);
  return rec;
}

/**
 * Ends the active recording when its browser has been silent for REC_IDLE_MS (paused: REC_PAUSE_MAX_MS); returns it then, else null.
 * `upSince`: when this host started. While no host ran, the browser could not reach one, so that time does not count.
 */
export function finishStale(nextOf: NextOf, now: number, upSince: number, onBad: (note: string, err: Error) => void): Recording | null {
  const rec = activeRecording(onBad);
  if (!rec || now - Math.max(Date.parse(rec.lastAt), upSince) < (rec.state === "paused" ? REC_PAUSE_MAX_MS : REC_IDLE_MS)) return null;
  end(rec, "idle", nextOf(rec.project), rec.lastAt);
  save(rec);
  return rec;
}

/**
 * For the text and summary steps: applies `change` when the recording is in one of the `from` states, else returns null. Check again
 * after every await this way: a late part can have reopened the recording meanwhile, and the step then has to stop.
 */
export function updateRecording(note: string, from: readonly AfterEnd[], change: (rec: Recording) => void): Recording | null {
  const rec = readRecording(note);
  if (!(from as readonly RecState[]).includes(rec.state)) return null;
  change(rec);
  save(rec);
  return rec;
}

/** Stores the text step's result for segment `n`, made from its first `bytes` bytes; null (nothing stored) when it has grown since. */
export function saveSegmentText(note: string, n: number, bytes: number, r: Pick<RecSegment, "state" | "tries" | "text" | "usd">): Recording | null {
  const rec = readRecording(note);
  const seg = rec.segs[n - 1];
  if (!seg || seg.bytes !== bytes) return null;
  Object.assign(seg, { state: r.state, tries: r.tries, text: r.text, usd: r.usd });
  save(rec);
  return rec;
}

/** Stores the owner's correction beside the text of segment `n` (null takes it away) and returns the segment. 409 when it has no text. */
export function fixSegment(note: string, n: unknown, text: unknown): RecSegment {
  if (!Number.isSafeInteger(n) || (n as number) < 1) throw invalid("n: expected a segment number");
  const fixed = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : text;
  if (fixed !== null && (typeof fixed !== "string" || !fixed || fixed.length > REC_FIX_MAX)) throw invalid(`text: expected 1 to ${REC_FIX_MAX} characters, or null`);
  const rec = readRecording(note);
  const seg = rec.segs[(n as number) - 1];
  if (!seg) throw new CliError(`note ${note} has no segment ${n}`, 1, "not_found");
  if (seg.state !== "done" || !seg.text) throw new CliError("This part has no text to correct.", 1, "conflict");
  if (fixed === null) delete seg.fixed;
  else seg.fixed = fixed;
  save(rec);
  return seg;
}

/** The audio of segment `n`: only its first `bytes` bytes count. Null when there is none (unknown, empty or deleted). */
export function segmentAudio(note: string, n: number): { path: string; mime: string; bytes: number } | null {
  const rec = readRecording(note);
  const seg = rec.segs[n - 1];
  if (!seg || seg.bytes === 0 || rec.audio === "deleted") return null;
  const path = segPath(note, seg);
  return statNoLink(path)?.isFile() ? { path, mime: seg.mime, bytes: seg.bytes } : null;
}

/** Deletes the audio, keeps text and summary; returns the bytes freed. Segments without text yet can't get one any more: failed. 409 while it runs. */
export function deleteAudio(note: string): number {
  const rec = readRecording(note);
  if (isActive(rec.state)) throw refused("Finish the recording first, then delete the audio.", "rec-active");
  const dir = dirOf(note);
  let freed = 0;
  // the files go first: a crash before rec.json is written says "kept" and the owner deletes again, never "deleted" with audio left
  for (const name of readdirSync(dir).filter((x) => AUDIO_RE.test(x))) {
    freed += lstatSync(join(dir, name)).size;
    rmSync(join(dir, name), { force: true });
  }
  rec.audio = "deleted";
  const open = rec.segs.filter((s) => s.state === "new");
  for (const s of open) s.state = "failed";
  if (open.length) { rec.state = "ready"; rec.why = null; }
  save(rec);
  return freed;
}

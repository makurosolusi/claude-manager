import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { cleanText } from "../tasks/tasks.owner.ts";
import { getTask } from "../tasks/tasks.store.ts";
import type { TasksHost } from "../tasks/tasks.sync.ts";
import { taskRef } from "../tasks/tasks.types.ts";
import { expandHome, readScreenshot, SOUND_EXTS, type ScreenshotFile, type ScreenshotOptions } from "../telegram/telegram.photo.file.ts";
import { prepareSound } from "./proofs.audio.ts";
import { findBefore, type FoundBefore } from "./proofs.before.ts";
import { clampArea, cropPng, pixels } from "./proofs.crop.ts";
import { findProof, insertProof, proofsDir, tracksOf, type StoredProof } from "./proofs.store.ts";
import { CAPTION_MAX, TRACK_TITLE_MAX, TRACKS_MAX, type Proof, type ProofShareArgs, type ProofTrack } from "./proofs.types.ts";
import { stillOf, stripVideo } from "./proofs.video.ts";

// `tasks.proof.add`: copies a manager's picture, video or sounds into the proofs folder and notes it on the task. The source is
// read by the same checked reader as `telegram photo` (allowed folders only, no links, no secret paths, content checked). A
// picture is re-encoded, which drops its EXIF data; a video or sound is rewritten without its metadata when ffmpeg is there.

const VIDEO_EXT = new Set([".mp4", ".webm", ".gif"]);
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const WEBP_QUALITY = 85;
/** The largest side webp can hold; a taller full-page shot is scaled down to it. */
const WEBP_MAX_SIDE = 16_383;
/** How long the same share counts as a retry of the first. */
const RETRY_MS = 5 * 60_000;

export interface Ready { bytes: Uint8Array; ext: string; at: number; width: number | null; height: number | null }

/** `f` re-encoded as webp, without its metadata; `nothing` says what a failure left undone. */
export async function picture(f: ScreenshotFile, nothing = "Nothing was shared."): Promise<Ready> {
  try {
    const bytes = await new Bun.Image(f.bytes).resize(WEBP_MAX_SIDE, WEBP_MAX_SIDE, { fit: "inside", withoutEnlargement: true }).webp({ quality: WEBP_QUALITY }).bytes();
    const { width, height } = await new Bun.Image(bytes).metadata();
    return { bytes, ext: ".webp", at: Math.round(f.mtimeMs), width, height };
  } catch (err) {
    throw new CliError(`the picture ${f.name} cannot be decoded (${(err as Error).message}). ${nothing}`);
  }
}

/** Writes every file into the proofs folder, then the row (`save`); on any failure none of them stays. */
export function storeFiles<T>(prefix: string, files: readonly Ready[], save: (paths: string[]) => T): T {
  const dir = proofsDir();
  assertTestWriteSafe(dir);
  const made: string[] = [];
  try {
    mkdirSync(dir, { recursive: true, mode: DIR_MODE });
    const paths = files.map((f) => {
      const path = join(dir, `${prefix}-${randomUUID()}${f.ext}`);
      made.push(`${path}.tmp`);
      writeFileSync(`${path}.tmp`, f.bytes, { mode: FILE_MODE, flag: "wx" });
      renameSync(`${path}.tmp`, path);
      made.push(path);
      return path;
    });
    return save(paths);
  } catch (err) {
    for (const p of made) rmSync(p, { force: true });
    throw err;
  }
}

function store<T>(task: number, files: readonly Ready[], save: (paths: string[]) => T): T {
  try {
    return storeFiles(String(task), files, save);
  } catch (err) {
    throw new CliError(`the proof for ${taskRef(task)} could not be saved (${(err as Error).message}). Nothing was shared.`);
  }
}

const isSound = (path: string) => SOUND_EXTS.includes(extname(path).toLowerCase());
const refused = (why: string) => new CliError(`${why} Nothing was shared.`);

/** The sounds handed in, with their titles; null when `after` is a picture or video. */
function soundsOf(a: ProofShareArgs): { file: string; title?: string }[] | null {
  if (a.tracks === undefined) {
    if (typeof a.after !== "string" || !a.after) throw refused("Give `after` (one file) or `tracks` (sounds to compare).");
    return isSound(a.after) ? [{ file: a.after }] : null;
  }
  if (a.after !== undefined) throw refused("Give `after` or `tracks`, not both.");
  if (!Array.isArray(a.tracks) || !a.tracks.length || a.tracks.length > TRACKS_MAX) throw refused(`\`tracks\` takes 1 to ${TRACKS_MAX} sounds.`);
  const several = a.tracks.length > 1;
  return a.tracks.map((t) => {
    if (typeof t?.file !== "string" || !isSound(t.file)) throw refused(`Each track needs a sound file (${SOUND_EXTS.join(", ")}).`);
    if (t.title !== undefined && typeof t.title !== "string") throw refused("A track's title must be text.");
    const title = t.title?.replace(/[\r\n\t]+/g, " ").trim();
    if (title && title.length > TRACK_TITLE_MAX) throw refused(`A track's title is at most ${TRACK_TITLE_MAX} characters.`);
    if (!title && several) throw refused("Each of several tracks needs a title.");
    return { file: t.file, ...(title ? { title: redactSecrets(title) } : {}) };
  });
}

export async function addProof(d: { db: Database; host: Pick<TasksHost, "list">; now: () => number; log: (line: string) => void }, a: ProofShareArgs): Promise<Proof> {
  const m = d.host.list().find((x) => x.id === a?.managerId);
  if (!m) throw new CliError(`no manager ${String(a?.managerId).slice(0, 60)}; only a manager the host runs shares proof`, 1, "not_found");
  const caption = redactSecrets(cleanText(a.caption, "caption", CAPTION_MAX, true));
  const task = Number.isSafeInteger(a.task) ? getTask(d.db, a.task) : null;
  if (!task) throw new CliError(`no task ${String(a.task).slice(0, 20)}. Nothing was shared.`, 1, "not_found");
  if (task.project !== m.projectKey) throw new CliError(`${taskRef(task.id)} belongs to another project. Nothing was shared.`, 1, "conflict");
  const read = (path: unknown, as: Pick<ScreenshotOptions, "video" | "audio"> = {}) => readScreenshot(expandHome(path) ?? "", [], { ...as, projects: [m.cwd], log: d.log });
  const sounds = soundsOf(a);
  const isVideo = !sounds && VIDEO_EXT.has(extname(a.after!).toLowerCase());
  const given = a.before === "none" ? undefined : a.before;
  if (sounds && given !== undefined) throw refused("`before` goes with a picture, not with sound.");
  if (sounds && a.area !== undefined) throw refused("`area` goes with a picture, not with sound.");
  if (isVideo && given !== undefined) throw new CliError("`before` goes with a picture, not with a video. Nothing was shared.");
  if (isVideo && a.area !== undefined) throw new CliError("`area` goes with a picture, not with a video. Nothing was shared.");
  // All are read before anything is stored, so one bad file stores nothing.
  const sources = sounds ? sounds.map((s) => read(s.file, { audio: true })) : [read(a.after, { video: isVideo })];
  const source = sources[0]!;
  const earlier = given === undefined ? null : read(given);
  let note: string | undefined;
  let poster: Ready | null = null;
  let ms: number | undefined;
  const video = async (): Promise<Ready> => {
    const ext = extname(source.real).toLowerCase();
    const clean = await stripVideo(source.bytes, ext, d.log);
    if (clean.why) note = `The video was stored as it is, its location and device metadata not removed (${clean.why}).`;
    const still = await stillOf(source.bytes, ext, d.log);
    ms = still.ms;
    // A still that cannot be decoded costs the card its picture, never the share.
    if (still.png) poster = await picture({ ...source, bytes: still.png }).catch((err: unknown) => { d.log(`proof: no still for ${taskRef(task.id)} (${(err as Error).message})`); return null; });
    return { bytes: clean.bytes ?? source.bytes, ext, at: Math.round(source.mtimeMs), width: poster?.width ?? null, height: poster?.height ?? null };
  };
  let after: Ready;
  let before: Ready | null = null;
  let beforeFrom: FoundBefore["from"] | null = null;
  let part: number | null = null;
  let tracks: { ready: Ready; track: Omit<ProofTrack, "file"> }[] = [];
  if (sounds) {
    tracks = await Promise.all(sources.map(async (f, i) => {
      const s = await prepareSound(f.bytes, extname(f.real).toLowerCase(), d.log);
      if (!s) throw refused(`${f.name} holds no sound that can be played.`);
      if (s.why) note = `The sound was stored as it is, its metadata not removed (${s.why}).`;
      const at = Math.round(f.mtimeMs);
      const { title } = sounds[i]!;
      return { ready: { bytes: s.bytes, ext: s.ext, at, width: null, height: null }, track: { at, ...(title ? { title } : {}), ...(s.ms === undefined ? {} : { ms: s.ms }), ...(s.wave ? { wave: s.wave } : {}) } };
    }));
    after = tracks[0]!.ready;
  } else if (isVideo) after = await video();
  else {
    const whole = a.area === undefined ? null : await pixels(source.bytes).catch((err: unknown) => {
      throw new CliError(`the picture ${source.name} cannot be decoded (${(err as Error).message}). Nothing was shared.`);
    });
    const area = whole && clampArea(a.area!, whole.width, whole.height);
    after = await picture(area ? { ...source, bytes: cropPng(whole!.png, area) } : source);
    part = area ? 1 : null;
    /** `f` as stored: cut to the same area when it has the size of `after`, else whole. */
    const beside = async (f: ScreenshotFile): Promise<Ready> => {
      if (!area) return picture(f);
      const px = await pixels(f.bytes);
      return picture(px.width === whole!.width && px.height === whole!.height ? { ...f, bytes: cropPng(px.png, area) } : f);
    };
    if (earlier) {
      before = await beside(earlier).catch((err: unknown) => {
        throw err instanceof CliError ? err : new CliError(`the picture ${earlier.name} cannot be decoded (${(err as Error).message}). Nothing was shared.`);
      });
    } else if (a.before === undefined) {
      const size = whole ? `${whole.width}x${whole.height}` : await pixels(source.bytes).then((p) => `${p.width}x${p.height}`);
      const found = findBefore({ db: d.db, task, after: source, size, read: (p) => read(p), log: d.log });
      if (found) {
        before = await beside(found.file).catch((err: unknown) => {
          d.log(`proof: the earlier picture found for ${taskRef(task.id)} cannot be used: ${(err as Error).message}`);
          return null;
        });
        beforeFrom = before && found.from;
      }
    }
  }
  const kind = sounds ? "audio" : isVideo ? "video" : "picture";
  const answer = (r: StoredProof): Proof => {
    const found = r.beforeFrom && `No \`before\` was given, so ${r.beforeFrom === "shot" ? "an earlier screenshot of the same page" : "the newest picture the owner attached to this request"} is used; to replace it, share again with \`before\` set to another picture, or "none" for no earlier one.`;
    const said = [note, found].filter(Boolean).join(" ");
    return {
      cmProof: r.id, task: task.id, kind, caption, ...(r.beforeFile ? { before: { file: r.beforeFile, at: r.beforeAt! } } : {}), after: { file: r.afterFile, at: r.afterAt },
      ...(r.beforeFrom === "owner" ? { beforeFrom: r.beforeFrom } : {}), ...(r.part ? { part: true as const } : {}),
      ...(r.posterFile ? { poster: r.posterFile } : {}), ...(r.ms === null ? {} : { ms: r.ms }), ...(said ? { note: said } : {}),
      ...(r.width && r.height ? { width: r.width, height: r.height } : {}),
      ...(r.tracks ? { tracks: tracksOf(r.tracks) } : {}),
    };
  };
  // A retry after a lost reply gets the proof already stored: the key holds what was handed in, not what was found.
  // Looked up after the last await, so two calls at once store one.
  const hash = (f: ScreenshotFile | null) => (f ? Bun.SHA256.hash(f.bytes, "hex") : "");
  const handed = sounds
    ? ["audio", ...sources.map(hash), JSON.stringify(sounds.map((s) => s.title ?? ""))].join(":")
    : [source, earlier].map(hash).concat(a.before === "none" ? ["none"] : [], a.area ? [JSON.stringify([a.area.x, a.area.y, a.area.width, a.area.height])] : []).join(":");
  let same;
  try {
    same = findProof(d.db, { taskId: task.id, caption, source: handed }, d.now() - RETRY_MS);
  } catch (err) {
    throw new CliError(`the proofs of ${taskRef(task.id)} cannot be read (${(err as Error).message}). Nothing was shared.`);
  }
  const kept = same && (sounds ? tracksOf(same.tracks)?.map((t) => t.file) : [same.afterFile, same.beforeFile, same.posterFile]);
  if (same && kept?.every((f) => f === null || existsSync(f))) return answer(same);
  // A picture may have an earlier one, a video may have a still; never both.
  const still = poster as Ready | null;
  const second = before ?? still;
  const files = sounds ? tracks.map((t) => t.ready) : second ? [after, second] : [after];
  return store(task.id, files, (paths) => {
    const [afterFile, secondFile] = paths;
    const beforeFile = before ? secondFile! : null;
    const posterFile = still ? secondFile! : null;
    const json = sounds ? JSON.stringify(tracks.map((t, i) => ({ file: paths[i]!, ...t.track }))) : null;
    const row = { beforeFile, beforeAt: before?.at ?? null, afterFile: afterFile!, afterAt: after.at, posterFile, ms: ms ?? null, beforeFrom, part, tracks: json };
    const id = insertProof(d.db, {
      ...row, taskId: task.id, managerId: m.id, kind, caption,
      width: after.width, height: after.height, bytes: files.reduce((n, f) => n + f.bytes.length, 0), at: d.now(), source: handed,
    });
    return answer({ ...row, id, width: after.width, height: after.height });
  });
}

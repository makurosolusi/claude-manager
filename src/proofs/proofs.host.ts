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
import { expandHome, readScreenshot, type ScreenshotFile } from "../telegram/telegram.photo.file.ts";
import { findProof, insertProof, proofsDir } from "./proofs.store.ts";
import { CAPTION_MAX, type Proof, type ProofFile, type ProofShareArgs } from "./proofs.types.ts";
import { stillOf, stripVideo } from "./proofs.video.ts";

// `tasks.proof.add`: copies a manager's picture or video into the proofs folder and notes it on the task. The source is read
// by the same checked reader as `telegram photo` (allowed folders only, no links, no secret paths, content checked). A picture
// is re-encoded, which drops its EXIF data; a video is remuxed without its metadata when ffmpeg is there.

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

export async function addProof(d: { db: Database; host: Pick<TasksHost, "list">; now: () => number; log: (line: string) => void }, a: ProofShareArgs): Promise<Proof> {
  const m = d.host.list().find((x) => x.id === a?.managerId);
  if (!m) throw new CliError(`no manager ${String(a?.managerId).slice(0, 60)}; only a manager the host runs shares proof`, 1, "not_found");
  const caption = redactSecrets(cleanText(a.caption, "caption", CAPTION_MAX, true));
  const task = Number.isSafeInteger(a.task) ? getTask(d.db, a.task) : null;
  if (!task) throw new CliError(`no task ${String(a.task).slice(0, 20)}. Nothing was shared.`, 1, "not_found");
  if (task.project !== m.projectKey) throw new CliError(`${taskRef(task.id)} belongs to another project. Nothing was shared.`, 1, "conflict");
  const read = (path: unknown, video: boolean) => readScreenshot(expandHome(path) ?? "", [], { video, projects: [m.cwd], log: d.log });
  const isVideo = typeof a.after === "string" && VIDEO_EXT.has(extname(a.after).toLowerCase());
  if (isVideo && a.before !== undefined) throw new CliError("`before` goes with a picture, not with a video. Nothing was shared.");
  const source = read(a.after, isVideo);
  const earlier = a.before === undefined ? null : read(a.before, false);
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
  const after: Ready = isVideo ? await video() : await picture(source);
  const before = earlier && await picture(earlier);
  const kind = isVideo ? "video" : "picture";
  const answer = (id: number, afterFile: ProofFile, beforeFile: ProofFile | null, still: string | null, length: number | null): Proof =>
    ({ cmProof: id, task: task.id, kind, caption, ...(beforeFile ? { before: beforeFile } : {}), after: afterFile, ...(still ? { poster: still } : {}), ...(length === null ? {} : { ms: length }), ...(note ? { note } : {}) });
  // A retry after a lost reply gets the proof already stored. Looked up after the last await, so two calls at once store one.
  const given = [source, earlier].map((f) => (f ? Bun.SHA256.hash(f.bytes, "hex") : "")).join(":");
  let same;
  try {
    same = findProof(d.db, { taskId: task.id, caption, source: given }, d.now() - RETRY_MS);
  } catch (err) {
    throw new CliError(`the proofs of ${taskRef(task.id)} cannot be read (${(err as Error).message}). Nothing was shared.`);
  }
  if (same && [same.afterFile, same.beforeFile, same.posterFile].every((f) => f === null || existsSync(f))) {
    return answer(same.id, { file: same.afterFile, at: same.afterAt }, same.beforeFile ? { file: same.beforeFile, at: same.beforeAt! } : null, same.posterFile, same.ms);
  }
  // A picture may have an earlier one, a video may have a still; never both.
  const still = poster as Ready | null;
  const second = before ?? still;
  return store(task.id, second ? [after, second] : [after], ([afterFile, secondFile]) => {
    const beforeFile = before ? secondFile! : null;
    const posterFile = still ? secondFile! : null;
    const id = insertProof(d.db, {
      taskId: task.id, managerId: m.id, kind, caption, beforeFile, beforeAt: before?.at ?? null, afterFile: afterFile!, afterAt: after.at,
      width: after.width, height: after.height, bytes: after.bytes.length + (second?.bytes.length ?? 0), at: d.now(), source: given, posterFile, ms: ms ?? null,
    });
    return answer(id, { file: afterFile!, at: after.at }, before ? { file: beforeFile!, at: before.at } : null, posterFile, ms ?? null);
  });
}

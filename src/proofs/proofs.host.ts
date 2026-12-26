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
import { findBefore, type FoundBefore } from "./proofs.before.ts";
import { clampArea, cropPng, pixels } from "./proofs.crop.ts";
import { findProof, insertProof, proofsDir, type StoredProof } from "./proofs.store.ts";
import { CAPTION_MAX, type Proof, type ProofShareArgs } from "./proofs.types.ts";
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
  const given = a.before === "none" ? undefined : a.before;
  if (isVideo && given !== undefined) throw new CliError("`before` goes with a picture, not with a video. Nothing was shared.");
  if (isVideo && a.area !== undefined) throw new CliError("`area` goes with a picture, not with a video. Nothing was shared.");
  const source = read(a.after, isVideo);
  const earlier = given === undefined ? null : read(given, false);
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
  if (isVideo) after = await video();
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
      const found = findBefore({ db: d.db, task, after: source, size, read: (p) => read(p, false), log: d.log });
      if (found) {
        before = await beside(found.file).catch((err: unknown) => {
          d.log(`proof: the earlier picture found for ${taskRef(task.id)} cannot be used: ${(err as Error).message}`);
          return null;
        });
        beforeFrom = before && found.from;
      }
    }
  }
  const kind = isVideo ? "video" : "picture";
  const answer = (r: StoredProof): Proof => {
    const found = r.beforeFrom && `No \`before\` was given, so ${r.beforeFrom === "shot" ? "an earlier screenshot of the same page" : "the newest picture the owner attached to this request"} is used; to replace it, share again with \`before\` set to another picture, or "none" for no earlier one.`;
    const said = [note, found].filter(Boolean).join(" ");
    return {
      cmProof: r.id, task: task.id, kind, caption, ...(r.beforeFile ? { before: { file: r.beforeFile, at: r.beforeAt! } } : {}), after: { file: r.afterFile, at: r.afterAt },
      ...(r.beforeFrom === "owner" ? { beforeFrom: r.beforeFrom } : {}), ...(r.part ? { part: true as const } : {}),
      ...(r.posterFile ? { poster: r.posterFile } : {}), ...(r.ms === null ? {} : { ms: r.ms }), ...(said ? { note: said } : {}),
      ...(r.width && r.height ? { width: r.width, height: r.height } : {}),
    };
  };
  // A retry after a lost reply gets the proof already stored: the key holds what was handed in, not what was found.
  // Looked up after the last await, so two calls at once store one.
  const handed = [source, earlier].map((f) => (f ? Bun.SHA256.hash(f.bytes, "hex") : ""))
    .concat(a.before === "none" ? ["none"] : [], a.area ? [JSON.stringify([a.area.x, a.area.y, a.area.width, a.area.height])] : []).join(":");
  let same;
  try {
    same = findProof(d.db, { taskId: task.id, caption, source: handed }, d.now() - RETRY_MS);
  } catch (err) {
    throw new CliError(`the proofs of ${taskRef(task.id)} cannot be read (${(err as Error).message}). Nothing was shared.`);
  }
  if (same && [same.afterFile, same.beforeFile, same.posterFile].every((f) => f === null || existsSync(f))) return answer(same);
  // A picture may have an earlier one, a video may have a still; never both.
  const still = poster as Ready | null;
  const second = before ?? still;
  return store(task.id, second ? [after, second] : [after], ([afterFile, secondFile]) => {
    const beforeFile = before ? secondFile! : null;
    const posterFile = still ? secondFile! : null;
    const row = { beforeFile, beforeAt: before?.at ?? null, afterFile: afterFile!, afterAt: after.at, posterFile, ms: ms ?? null, beforeFrom, part };
    const id = insertProof(d.db, {
      ...row, taskId: task.id, managerId: m.id, kind, caption,
      width: after.width, height: after.height, bytes: after.bytes.length + (second?.bytes.length ?? 0), at: d.now(), source: handed,
    });
    return answer({ ...row, id, width: after.width, height: after.height });
  });
}

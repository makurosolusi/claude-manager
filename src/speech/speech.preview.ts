import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";

// Voice previews paid for once: each sample lives in <appDir>/speech/previews/<sha256(id|model|voice|text)>.<mp3|wav>, so a
// replay costs nothing. The file name is a hash, never a key or a voice name. Written to a temp file then renamed (a reader
// never sees half a sample); the oldest go first past PREVIEW_MAX_FILES or PREVIEW_MAX_BYTES. No config, no migration.

export const PREVIEW_MAX_FILES = 300;
export const PREVIEW_MAX_BYTES = 40 * 1024 * 1024;
export type PreviewExt = "mp3" | "wav";
export interface PreviewCaps {
  files: number;
  bytes: number;
}
const EXTS: readonly PreviewExt[] = ["mp3", "wav"];

export const previewDir = () => join(appDir(), "speech", "previews");

/** The cache key of one sample. */
export const previewKey = (id: string, model: string, voice: string, text: string): string =>
  createHash("sha256").update([id, model, voice, text].join("|")).digest("hex");

/** The stored sample for `key`, or null. A hit counts as use, so a replayed sample is the last to go. */
export async function previewGet(key: string, dir = previewDir()): Promise<{ bytes: Uint8Array<ArrayBuffer>; ext: PreviewExt } | null> {
  for (const ext of EXTS) {
    const path = join(dir, `${key}.${ext}`);
    const file = Bun.file(path);
    if (!(await file.exists())) continue;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const now = new Date();
    await utimes(path, now, now).catch(() => undefined); // best effort: only the eviction order depends on it
    return { bytes, ext };
  }
  return null;
}

/** Stores `bytes` under `key` (temp file, then rename) and evicts the oldest samples past the caps. */
export async function previewPut(key: string, bytes: Uint8Array, ext: PreviewExt, dir = previewDir(), caps: PreviewCaps = { files: PREVIEW_MAX_FILES, bytes: PREVIEW_MAX_BYTES }): Promise<void> {
  await mkdir(dir, { recursive: true });
  const temp = join(dir, `${key}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes);
    await rename(temp, join(dir, `${key}.${ext}`));
  } catch (err) {
    await rm(temp, { force: true });
    throw new Error(`preview cache: could not store a sample in ${dir}: ${err instanceof Error ? err.message : String(err)}`);
  }
  await evict(dir, caps);
}

async function evict(dir: string, caps: PreviewCaps): Promise<void> {
  const rows: { file: string; size: number; at: number }[] = [];
  for (const name of await readdir(dir)) {
    if (!EXTS.some((e) => name.endsWith(`.${e}`))) continue;
    const file = join(dir, name);
    const s = await stat(file).catch(() => null); // gone already: another put evicted it
    if (s) rows.push({ file, size: s.size, at: s.mtimeMs });
  }
  rows.sort((a, b) => a.at - b.at || (a.file < b.file ? -1 : 1));
  let size = rows.reduce((n, r) => n + r.size, 0);
  let count = rows.length;
  for (const r of rows) {
    if (count <= caps.files && size <= caps.bytes) break;
    await rm(r.file, { force: true });
    count--;
    size -= r.size;
  }
}

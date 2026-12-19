import type { Database } from "bun:sqlite";
import { readdirSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

// Copies of the files the bot sent the owner (telegram/media/<history id>.<ext>, 0600) and their retention. Only the
// types below are copied; anything else is recorded without a copy (`file: null`).

/** The file types a copy is kept of, by MIME type. */
export const MEDIA_EXT: Readonly<Record<string, string>> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm",
};
const DAY_MS = 24 * 60 * 60 * 1000;
/** Media copies are kept this long (owner decision 2026-12-19). */
export const MEDIA_KEEP_MS = 30 * DAY_MS;
/** Total size of the kept copies; past it the oldest go first (owner decision 2026-12-19). */
export const MEDIA_MAX_BYTES = 300 * 1024 * 1024;

/** Writes the copy of history row `id`; returns its file name, or null for a type that is not kept. */
export async function keepMedia(dir: string, id: number, mime: string, data: Uint8Array): Promise<string | null> {
  const ext = MEDIA_EXT[mime];
  if (!ext) return null;
  const file = `${id}.${ext}`;
  // Not Bun.write: in Bun 1.4.5 it creates the file 0644 despite `mode`; writeFile creates it 0600 from the start.
  await writeFile(join(dir, file), data, { mode: 0o600 });
  return file;
}

/** The only names a kept copy has: `<history id>.<ext>`. */
const COPY_NAME = /^\d+\.(png|jpe?g|webp|gif|mp4|webm)$/;

/** Deletes the kept copies named in `files` (already gone is fine); a name that is not a copy's is never touched. */
export function dropFiles(dir: string, files: readonly (string | null)[]): void {
  for (const f of files) if (f && COPY_NAME.test(f)) rmSync(join(dir, f), { force: true });
}

/** Deletes copies no row names (left by a crash or a failed prune), so they cannot sit outside the size cap. */
export function sweepOrphans(db: Database, dir: string): void {
  const named = new Set(db.query<{ file: string }, []>("SELECT json_extract(media, '$.file') AS file FROM tg_messages WHERE json_extract(media, '$.file') IS NOT NULL").all().map((r) => r.file));
  dropFiles(dir, readdirSync(dir).filter((f) => !named.has(f)));
}

/** Drops copies older than MEDIA_KEEP_MS or past MEDIA_MAX_BYTES (newest kept first); the row stays, its file becomes null. */
export function pruneMedia(db: Database, dir: string, now: number, maxBytes = MEDIA_MAX_BYTES): void {
  const rows = db.query<{ id: number; at: number; file: string; bytes: number | null }, []>(
    "SELECT id, at, json_extract(media, '$.file') AS file, json_extract(media, '$.bytes') AS bytes FROM tg_messages WHERE json_extract(media, '$.file') IS NOT NULL ORDER BY id DESC",
  ).all();
  const clear = db.query<unknown, [number]>("UPDATE tg_messages SET media = json_set(media, '$.file', NULL) WHERE id = ?");
  let total = 0;
  for (const r of rows) {
    total += r.bytes ?? 0;
    if (r.at >= now - MEDIA_KEEP_MS && total <= maxBytes) continue;
    dropFiles(dir, [r.file]);
    clear.run(r.id);
  }
}

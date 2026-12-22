import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { sniffImage } from "../workspace.image.ts";
import { confine, NOTES_DIR_MODE, NOTES_FILE_MODE, notesRoot, projectOf, SHA_RE } from "./notes.paths.ts";
import { writeAtomic } from "./notes.store.ts";
import { NOTE_IMAGE_MAX_BYTES, type NoteImage } from "./notes.types.ts";

// Images of notes: png, jpeg, webp or gif (by their first bytes, never by name), at most NOTE_IMAGE_MAX_BYTES, stored once per content
// as `assets/<sha256>.<ext>`. The browser's bytes are too big for the host socket, so the server stages them (after the same check)
// under `notes/.staging/<uuid>` and the host moves them into place.

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXTS = ["png", "jpg", "gif", "webp"] as const;
/** Also holds the parts of a recording on their way to the host (notes.rec.store.ts); `sweepStaging` clears both. */
export const stagingDir = () => join(notesRoot(), ".staging");

/** The image type of `bytes`, or a 400 saying why not (empty, too big, not png/jpeg/webp/gif). */
export function checkImage(bytes: Uint8Array): { ext: (typeof EXTS)[number] } {
  if (bytes.byteLength === 0) throw new CliError("image: empty body");
  if (bytes.byteLength > NOTE_IMAGE_MAX_BYTES) throw new CliError(`image: over ${NOTE_IMAGE_MAX_BYTES} bytes`);
  const type = sniffImage(bytes);
  if (!type) throw new CliError("image: use png, jpeg, webp or gif");
  return { ext: type.ext };
}

/** Checks `bytes` and stages them for the host; returns the staging id. */
export function stageNoteImage(bytes: Uint8Array): string {
  checkImage(bytes);
  const id = crypto.randomUUID();
  mkdirSync(stagingDir(), { recursive: true, mode: NOTES_DIR_MODE });
  writeFileSync(join(stagingDir(), id), bytes, { mode: NOTES_FILE_MODE });
  return id;
}

/** Moves staged upload `id` into the project's `assets/` (checked again here: the host does not trust the staging folder). */
export function storeStaged(id: string, project?: string): NoteImage {
  if (!UUID_RE.test(id)) throw new CliError("staged: expected the id of a staged upload");
  const p = projectOf(project);
  const file = join(stagingDir(), id);
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new CliError(`no staged upload ${id}`, 1, "not_found");
    throw err;
  }
  try {
    const { ext } = checkImage(bytes);
    const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    const dir = confine(p, ["assets"], { create: true, dirLast: true });
    if (!existsSync(join(dir, `${sha}.${ext}`))) writeAtomic(confine(p, ["assets", `${sha}.${ext}`]), bytes);
    return { sha, ext, url: `/api/notes/assets/${sha}?project=${p}` };
  } finally {
    rmSync(file, { force: true });
  }
}

/** Staged uploads the host never took (it was down) are removed after this long. */
export const STAGING_TTL_MS = 60 * 60 * 1000;

/** Removes staged uploads older than STAGING_TTL_MS; returns how many went. */
export function sweepStaging(now: number): number {
  let names: string[];
  try {
    names = readdirSync(stagingDir());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw new Error(`list staged note images: ${(err as Error).message}`, { cause: err });
  }
  let n = 0;
  for (const name of names.filter((x) => UUID_RE.test(x))) {
    if (now - statSync(join(stagingDir(), name)).mtimeMs > STAGING_TTL_MS) { rmSync(join(stagingDir(), name), { force: true }); n++; }
  }
  return n;
}

/** The stored file of image `sha` in `project`, or null. */
export function assetPath(project: string, sha: string): { path: string; ext: string } | null {
  if (!SHA_RE.test(sha)) return null;
  for (const ext of EXTS) {
    const path = confine(projectOf(project), ["assets", `${sha}.${ext}`]);
    if (existsSync(path)) return { path, ext };
  }
  return null;
}

/** Where `exportNoteAsset` puts copies: one folder in the OS temp dir that an agent's Read can open. */
export const ASSET_SCRATCH_DIR = "claude-manager-note-assets";

/**
 * Copies the stored image `sha` of `project` to a scratch file and returns its path, so an agent can look at a picture the owner pasted
 * into a note. Only files of `assets/` are reachable (sha and project are checked, the path is confined); the bytes are re-checked as an image.
 */
export function exportNoteAsset(project: string | undefined, sha: string): string {
  if (!SHA_RE.test(sha)) throw new CliError("sha: expected 64 hex characters (the part after /api/notes/assets/)", 1, "invalid");
  const p = projectOf(project);
  const found = assetPath(p, sha);
  if (!found) throw new CliError(`no note image ${sha} in project ${p}`, 1, "not_found");
  const bytes = readFileSync(found.path);
  checkImage(bytes);
  const dir = join(tmpdir(), ASSET_SCRATCH_DIR);
  mkdirSync(dir, { recursive: true, mode: NOTES_DIR_MODE });
  const out = join(dir, `${p}-${sha}.${found.ext}`);
  writeFileSync(out, bytes, { mode: NOTES_FILE_MODE });
  return out;
}

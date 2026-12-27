import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, parse, relative, sep } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { sniffImage } from "../workspace.image.ts";
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES } from "../workspace.limits.ts";
import { atomicWrite } from "./workspace.atomic.ts";
import { confine, touchesGit } from "./workspace.path.ts";

// Upload helpers for the workspace: project files (any type, de-duped) and chat image staging (sniffed, small).

export { MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES } from "../workspace.limits.ts";
const MAX_NAME_CHARS = 120;
const MAX_DEDUPE = 999;
const DEFAULT_NAME = "file";

export { sniffImage, type ImageType } from "../workspace.image.ts";

/** A safe file name: base name only, no control characters or separators, no leading dots, bounded length. */
export function cleanName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex -- control and bidi override characters (they disguise an extension) are exactly what is stripped
  const name = base.replace(/[\u0000-\u001f\u007f<>:"|?*\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/^[.\s]+/, "").trim().slice(0, MAX_NAME_CHARS);
  return name || DEFAULT_NAME;
}

export const stagingDir = () => join(appDir(), "workspace", "uploads");
/** The host reads staged images as `<dir>/<uuid>` (no extension) and sniffs the type itself. */
const stagedPath = (id: string) => join(stagingDir(), id);

/** Stages a chat image under the app dir (its cleaned `name`, if given, beside it as `<id>.name`) and returns its id; 400 when it is too big or not png/jpeg/gif/webp. */
export function stageImage(bytes: Uint8Array, name?: string | null): string {
  if (bytes.byteLength === 0) throw new CliError("image: empty body");
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new CliError(`image: over ${MAX_IMAGE_BYTES} bytes`);
  const type = sniffImage(bytes);
  if (!type) throw new CliError("image: use png, jpeg, gif or webp");
  const id = crypto.randomUUID();
  mkdirSync(stagingDir(), { recursive: true, mode: 0o700 });
  writeFileSync(stagedPath(id), bytes, { mode: 0o600 });
  if (name) writeFileSync(`${stagedPath(id)}.name`, cleanName(name), { mode: 0o600 }); // read by the host's storeSent (stagedNamePath)
  return id;
}

/** Checks staged ids (UUIDs of existing uploads, at most 10) and returns them for the host; 400 otherwise. */
export function stagedImageIds(ids: unknown): string[] {
  if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS) throw new CliError(`attachments: expected at most ${MAX_ATTACHMENTS} ids`);
  return ids.map((id) => {
    if (typeof id !== "string" || !isSafeSessionId(id)) throw new CliError("attachments: ids must be UUIDs");
    if (!existsSync(stagedPath(id))) throw new CliError(`attachments: unknown upload ${id}`);
    return id;
  });
}

/** Saves `bytes` as `<root>/<dir>/<clean name>`, adding " (n)" before the extension when the name is taken. Returns the path relative to root. */
export function saveIntoProject(root: string, dir: string, rawName: string, bytes: Uint8Array): { path: string; name: string } {
  if (bytes.byteLength === 0) throw new CliError("upload: empty body");
  const name = cleanName(rawName);
  if (touchesGit(name)) throw new CliError("name: writing into .git is not allowed");
  const folder = confine(root, dir, true);
  mkdirSync(folder, { recursive: true });
  confine(root, relative(root, folder), true); // re-check after mkdir: a symlink made the folder real
  const { name: stem, ext } = parse(name);
  for (let n = 0; n <= MAX_DEDUPE; n++) {
    const candidate = n === 0 ? name : `${stem} (${n})${ext}`;
    const target = confine(root, relative(root, join(folder, candidate)), true);
    try {
      atomicWrite(target, bytes, { exclusive: true });
      return { path: relative(root, target).split(sep).join("/"), name: candidate }; // the page's paths use `/`, as in workspace.files.ts
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw new CliError(`upload: cannot write ${candidate}: ${(err as NodeJS.ErrnoException).code ?? "unknown error"}`, 1, "server");
    }
  }
  throw new CliError(`upload: too many files named ${name}`, 1, "conflict");
}

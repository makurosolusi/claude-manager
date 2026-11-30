import { basename } from "node:path";
import { CliError } from "../cli.error.ts";
import { StaleConfigError, withConfigLock } from "../config/config.apply.ts";
import { HttpError } from "../server/filter.params.ts";
import { MAX_MD_VIEW_BYTES } from "./memory.read.ts";
import { maskText } from "./secret.mask.ts";
import { readPinnedBytes, type PinHooks } from "./pinned.read.ts";
import { assertWritablePath, backupFile, backupSuffixFor, defaultWriteRoots, etagOf, isWithin, writeTextAtomic } from "./text.file.ts";

// The one writer for the four canonical CLAUDE.md files (PLAN/17 §6). Which paths qualify is the caller's job (memory.read.ts
// `canonicalMemoryPaths`); everything else here is the write mechanics: cap, etag, secret refusal, backup, atomic write.

/** Largest text PUT /memory accepts (the write guard's body cap is 64 KiB). */
export const MAX_MD_EDIT_BYTES = 60 * 1024;
const HTTP_TOO_LARGE = 413;
/** Shown for a file that needed masking: the served text is masked, so saving it back would destroy the secret. */
export const SECRET_REASON = "looks like it holds a secret; edit it in your editor";

/** The file changed since the page read it: 412 (errorResponse maps StaleConfigError). */
export class StaleMemoryError extends StaleConfigError {
  constructor(path: string) {
    super();
    this.message = `${basename(path)} changed on disk since this page read it; reload`;
  }
}

/**
 * Under the config lock: refuse a symlink to outside the project or claudeDir (409, `assertWritablePath`), compare the
 * etag (412), refuse a file that holds a secret (409), back up the old bytes under `backupSuffixFor("md", scope, path)`
 * and write atomically. A missing file has etag "none" and is created. Returns the new text's etag. `roots` overrides
 * the default write roots (skills, commands and rules pass their scope's root).
 */
export async function writeMemoryFile(path: string, expectedEtag: string, text: string, scope: string, roots?: string[], hooks?: PinHooks): Promise<string> {
  if (Buffer.byteLength(text) > MAX_MD_EDIT_BYTES) {
    throw new HttpError(HTTP_TOO_LARGE, `text is over the ${MAX_MD_EDIT_BYTES} byte edit limit`);
  }
  return withConfigLock(async () => {
    assertWritablePath(path, roots);
    const read = await readPinnedBytes(path, MAX_MD_VIEW_BYTES, ({ real }) => (roots ?? defaultWriteRoots(path, real)).some((r) => isWithin(r, real)), hooks);
    const before = read?.bytes.toString("utf8");
    if (etagOf(before) !== expectedEtag) throw new StaleMemoryError(path);
    if (before !== undefined && maskText(before, { prose: true }).masked) throw new CliError(SECRET_REASON, 1, "conflict");
    if (read) await backupFile(path, backupSuffixFor("md", scope, path), roots, read);
    await writeTextAtomic(path, text, roots);
    return etagOf(text);
  });
}

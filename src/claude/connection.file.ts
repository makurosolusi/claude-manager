import { chmodSync, mkdirSync, readdirSync, rmSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";

// Owner-only files for the connection list, its health state and its backups: 0600 files in 0700 folders, written atomically.

export const SECRET_FILE_MODE = 0o600;
export const SECRET_DIR_MODE = 0o700;
const STALE_TMP_MS = 60_000;

/** Creates `dir` (and parents) owner-only; an existing folder is narrowed to 0700. */
export function ensureSecretDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: SECRET_DIR_MODE });
  chmodSync(dir, SECRET_DIR_MODE);
}

/** Removes leftover `<file>.*.tmp` from a crashed write (older than a minute, so a write in flight is safe). */
function sweepStaleTmp(path: string): void {
  const dir = dirname(path);
  const prefix = `${basename(path)}.`;
  for (const name of readdirSync(dir)) {
    const f = join(dir, name);
    if (name.startsWith(prefix) && name.endsWith(".tmp") && Date.now() - statSync(f).mtimeMs > STALE_TMP_MS) rmSync(f, { force: true });
  }
}

/** Writes `data` to `path` through a temp file and a rename, mode 0600 whatever the umask. */
export function writeSecretFile(path: string, data: string): void {
  assertTestWriteSafe(path);
  mkdirSync(dirname(path), { recursive: true, mode: SECRET_DIR_MODE });
  sweepStaleTmp(path);
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, data, { mode: SECRET_FILE_MODE });
    chmodSync(tmp, SECRET_FILE_MODE); // the umask can only narrow the create mode; this makes 0600 certain
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${(err as Error).message}`, { cause: err });
  }
}

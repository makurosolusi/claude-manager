import { closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { realPath } from "../storage/path.real.ts";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { redactSecrets } from "../policy/secret.redact.ts";
import type { ShellProgress } from "./shells.types.ts";

// A background shell's output file: a bounded read of its end, and the last `[progress] 7/40 eta 1080s label` line in it.

/** Most bytes of the output the tail API returns. */
export const TAIL_MAX_BYTES = 16 * 1024;
/** Most bytes read to find the progress line. */
export const PROGRESS_READ_BYTES = 8 * 1024;
const LINE_RE = /^\[progress\] (\d+)\/(\d+)(?: eta (\d+)s)?(?: (.*))?$/;
const LABEL_MAX = 120;

/** The last `[progress]` line of `text`, or undefined. */
export function parseProgress(text: string): ShellProgress | undefined {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = LINE_RE.exec(lines[i]!.trimEnd());
    if (!m) continue;
    const [done, total] = [Number(m[1]), Number(m[2])];
    if (!(total > 0)) continue;
    return { done, total, ...(m[3] ? { etaMs: Number(m[3]) * 1000 } : {}), ...(m[4] ? { label: redactSecrets(m[4]).slice(0, LABEL_MAX) } : {}) };
  }
  return undefined;
}

/** The last `max` bytes of a file and its size; empty while the file does not exist. Throws with the path on any other failure. */
export function readTail(path: string, max: number): { text: string; size: number } {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { text: "", size: 0 };
    throw new Error(`read shell output ${path}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(max, size);
    const buf = Buffer.alloc(len);
    const got = len ? readSync(fd, buf, 0, len, size - len) : 0;
    return { text: buf.subarray(0, got).toString("utf8"), size };
  } catch (err) {
    throw new Error(`read shell output ${path}: ${(err as Error).message}`, { cause: err });
  } finally {
    closeSync(fd);
  }
}

/** Where the CLI keeps a session's background output: `<tmp>/claude-<uid>/<project>/<session>/tasks/<id>.output`. */
const TASKS_FILE_RE = /\/claude-[^/]+\/[^/]+\/[^/]+\/tasks\/[\w-]+\.output$/;

/** The real folders temp files live under (`/tmp` is a link to `/private/tmp` on macOS). */
const tempRoots = (): string[] => [...new Set(["/tmp", tmpdir()].flatMap((d) => {
  try {
    return [realPath(d)];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return []; // this system has no such folder
    throw new Error(`resolve temp folder ${d}: ${(err as Error).message}`, { cause: err });
  }
}))];

/** Lexical part of the check: absolute, normalized (no `..`), the CLI's tasks-folder shape, named for task `id`. */
export const looksLikeOutput = (path: string, id: string): boolean => resolve(path) === path && basename(path) === `${id}.output` && TASKS_FILE_RE.test(path);

/**
 * `path` when it is the CLI's output file of task `id`: absolute with no `..`, shaped like the CLI's tasks folder, inside a
 * temp root once its folders are resolved, and not itself a link. Otherwise null (a forged or escaping path is never read).
 */
export function safeOutputPath(path: string, id: string): string | null {
  if (!looksLikeOutput(path, id)) return null;
  let real: string;
  try {
    real = join(realPath(dirname(path)), basename(path));
    if (lstatSync(real).isSymbolicLink()) return null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`check shell output ${path}: ${(err as Error).message}`, { cause: err });
    return null; // not written yet, or gone: nothing to read
  }
  return tempRoots().some((r) => real.startsWith(`${r}/`)) && TASKS_FILE_RE.test(real) ? real : null;
}

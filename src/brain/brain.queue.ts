import { readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { realPath } from "../storage/path.real.ts";
import { brainQueueFile } from "./brain.paths.ts";

/** One line a hook appended to `brain/queue.jsonl` while the host was down (PLAN/10 §7.4). */
export interface QueueLine {
  ts: string;
  session: string;
  transcript_path: string;
  trigger: string;
}

const DRAINING = ".draining-";
const isEnoent = (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT";
const isQueueLine = (v: unknown): v is QueueLine => {
  const l = v as Partial<QueueLine> | null;
  return !!l && typeof l.session === "string" && typeof l.transcript_path === "string" && typeof l.trigger === "string" && typeof l.ts === "string";
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Checks a queue line the host did not write itself: the session must be a UUID and the transcript a
 * `<session>.jsonl` under `claudeDir()/projects/` (symlinks resolved, so `..` and links cannot escape).
 * Returns the resolved transcript path, or `{ reason }`.
 */
export function checkQueueLine(l: Pick<QueueLine, "session" | "transcript_path">): { path: string } | { reason: string } {
  if (!UUID_RE.test(l.session)) return { reason: "session is not a UUID" };
  let real: string;
  let root: string;
  try {
    real = realPath(l.transcript_path);
    root = realPath(join(claudeDir(), "projects"));
  } catch (err) {
    return { reason: `transcript path unreadable: ${(err as NodeJS.ErrnoException).code ?? "error"}` };
  }
  if (!real.startsWith(root + sep)) return { reason: "transcript is outside the projects directory" };
  if (basename(real) !== `${l.session}.jsonl`) return { reason: "transcript name does not match the session" };
  return { path: real };
}

function parseLines(text: string): QueueLine[] {
  const out: QueueLine[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const v: unknown = JSON.parse(raw);
      if (isQueueLine(v)) out.push(v);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      // a torn line from a hook cut mid-append: not a queue entry, skip it
    }
  }
  return out;
}

/**
 * Hands every line of the hook queue to `consume`, one file at a time, and deletes a file only after `consume` returned
 * for its lines. The file is renamed first, so a hook appending meanwhile creates a fresh queue file instead of
 * writing into the one being read. If `consume` throws, that file and the later ones stay on disk for the next drain
 * (checkpoint offsets make a re-run harmless) and the error propagates; files already consumed stay consumed.
 */
export function drainQueue(consume: (lines: QueueLine[]) => void, file: string = brainQueueFile()): void {
  const dir = dirname(file);
  const name = basename(file);
  try {
    renameSync(file, join(dir, `${name}${DRAINING}${Date.now()}-${process.pid}`));
  } catch (err) {
    if (!isEnoent(err)) throw new Error(`drain brain queue ${file}: ${(err as Error).message}`, { cause: err });
  }
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.startsWith(`${name}${DRAINING}`));
  } catch (err) {
    if (isEnoent(err)) return;
    throw new Error(`list brain queue dir ${dir}: ${(err as Error).message}`, { cause: err });
  }
  for (const n of names.sort()) {
    const path = join(dir, n);
    let lines: QueueLine[];
    try {
      lines = parseLines(readFileSync(path, "utf8"));
    } catch (err) {
      throw new Error(`read brain queue file ${path}: ${(err as Error).message}`, { cause: err });
    }
    consume(lines);
    rmSync(path, { force: true });
  }
}

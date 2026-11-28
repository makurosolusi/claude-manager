import { readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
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
 * Takes every line out of the hook queue. The file is renamed first, so a hook appending meanwhile creates a fresh
 * queue file instead of writing into the one being read; leftovers of a crashed drain are picked up too.
 */
export function drainQueue(file: string = brainQueueFile()): QueueLine[] {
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
    if (isEnoent(err)) return [];
    throw new Error(`list brain queue dir ${dir}: ${(err as Error).message}`, { cause: err });
  }
  const out: QueueLine[] = [];
  for (const n of names.sort()) {
    const path = join(dir, n);
    out.push(...parseLines(readFileSync(path, "utf8")));
    rmSync(path, { force: true });
  }
  return out;
}

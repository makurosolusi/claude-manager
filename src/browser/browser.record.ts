import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { reasonProblem } from "../policy/decisions.log.ts";
import type { RunResult } from "./browser.runner.ts";
import { shotsDir } from "./browser.paths.ts";

// `browser record`: a short screen recording of a session, made by agent-browser's own `record start <path>` / `record stop`
// (a .webm written by the browser itself, so no ffmpeg or other tool is needed on our side). The length is capped: 10 s by
// default, 120 s at most, and anything over 30 s needs the owner's order, which is audited (browser.command.record.ts).

/** Seconds recorded when the agent gives none. */
export const RECORD_DEFAULT_SECONDS = 10;
/** The longest recording, whoever orders it. */
export const RECORD_MAX_SECONDS = 120;
/** Above this many seconds the agent must quote the owner's explicit order. */
export const RECORD_FREE_SECONDS = 30;
/** The file type agent-browser writes with no other tool installed. */
export const RECORD_EXT = ".webm";
const MS = 1000;

/** What a recording needs from outside: agent-browser's two verbs, a clock and a wait (fakes in tests). */
export interface RecordIo {
  start(path: string): Promise<RunResult>;
  stop(): Promise<RunResult>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface RecordResult { path: string; bytes: number; seconds: number }

/**
 * The length to record: the default with none given, else a whole number of seconds up to the maximum. Over the free
 * limit it needs `ownerOrdered`, the quote of the owner's order (the dashboard's Record button passes the owner's own click).
 */
export function recordSeconds(seconds: number | undefined, ownerOrdered?: string): number {
  if (seconds === undefined) return RECORD_DEFAULT_SECONDS;
  if (!Number.isInteger(seconds) || seconds < 1) throw new CliError("record: --seconds must be a whole number of seconds, 1 or more");
  if (seconds > RECORD_MAX_SECONDS) throw new CliError(`record: --seconds ${seconds} is over the ${RECORD_MAX_SECONDS} s maximum`);
  if (seconds > RECORD_FREE_SECONDS) {
    const why = reasonProblem(ownerOrdered);
    if (why) throw new CliError(`record: more than ${RECORD_FREE_SECONDS} s needs the owner's explicit order (${why.replace("reason is required: ", "the quote needs ")}). Ask the owner; if they order it, run again with --owner-ordered "<their words, quoted>".`);
  }
  return seconds;
}

const firstLine = (r: RunResult) => ((r.err || r.out).trim().split("\n")[0] ?? "no output").slice(0, 200);

/** Starts the recording to `<dir>/<id>-<time>.webm`, waits `seconds`, stops it and checks the file; the recording is stopped even when the wait fails. */
export async function recordClip(id: string, seconds: number, io: RecordIo, dir: string = shotsDir()): Promise<RecordResult> {
  mkdirSync(dir, { recursive: true }); // a fresh home has no shots folder yet
  const began = io.now();
  const path = join(dir, `${id}-${new Date(began).toISOString().replace(/[:.]/g, "-")}${RECORD_EXT}`);
  const started = await io.start(path);
  if (started.code !== 0) throw new CliError(`record: could not start recording ${id}: ${firstLine(started)}`, started.code || 1, "conflict");
  let stopped: RunResult;
  try {
    await io.sleep(seconds * MS);
  } finally {
    stopped = await io.stop();
  }
  if (stopped.code !== 0) throw new CliError(`record: could not stop the recording of ${id}: ${firstLine(stopped)}`, stopped.code || 1, "server");
  let bytes: number;
  try {
    bytes = statSync(path).size;
  } catch (err) {
    throw new CliError(`record: ${id} said it stopped but no file was saved at ${path} (${(err as NodeJS.ErrnoException).code ?? String(err)})`, 1, "server");
  }
  if (bytes === 0) throw new CliError(`record: the recording ${path} is empty; the page may have shown nothing`, 1, "server");
  return { path, bytes, seconds: Math.round((io.now() - began) / (MS / 10)) / 10 };
}

/** "<size>, <n> s" as the CLI and the dashboard show it. */
export function recordSummary(r: RecordResult): string {
  const kb = Math.max(1, Math.round(r.bytes / 1024));
  return `${kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`}, ${r.seconds} s`;
}

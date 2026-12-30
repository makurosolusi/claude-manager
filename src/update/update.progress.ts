import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { UpdateRunKind } from "./update.offer.types.ts";

const MB = 1_048_576;
const BAR_WIDTH = 10;
const REDRAW_MS = 100;

/** Progress sink for the update flow: step lines plus a download bar. */
export interface UpdateProgress {
  step(message: string): void;
  download(done: number, total: number | null): void;
  endDownload(): void;
}

/** Megabytes with one decimal, e.g. "62.5". */
export const mb = (bytes: number): string => (bytes / MB).toFixed(1);

/** One bar line, e.g. `[#####-----] 48%  30.0/62.5 MB  4.1 MB/s`; without a total, bytes so far and speed only. */
export function formatBar(done: number, total: number | null, bytesPerSec: number): string {
  const speed = `${mb(bytesPerSec)} MB/s`;
  if (total === null || total <= 0) return `${mb(done)} MB  ${speed}`;
  const pct = Math.min(100, Math.floor((done / total) * 100));
  const filled = Math.floor((pct / 100) * BAR_WIDTH);
  return `[${"#".repeat(filled)}${"-".repeat(BAR_WIDTH - filled)}] ${pct}%  ${mb(done)}/${mb(total)} MB  ${speed}`;
}

/** Progress writing to `out`: the redrawn bar only when `tty`, step lines always; `quiet` prints nothing. */
export function createProgress(out: { write(s: string): unknown }, tty: boolean, quiet = false, now: () => number = Date.now): UpdateProgress {
  let start = 0;
  let last = 0;
  let drawn = false;
  return {
    step: (message) => {
      if (!quiet) out.write(`${message}\n`);
    },
    download: (done, total) => {
      if (quiet || !tty) return;
      const t = now();
      if (start === 0) start = t;
      if (t - last < REDRAW_MS && (total === null || done < total)) return;
      last = t;
      const secs = Math.max((t - start) / 1000, 0.001);
      out.write(`\r${formatBar(done, total, done / secs)}\x1b[K`);
      drawn = true;
    },
    endDownload: () => {
      if (drawn) out.write("\n");
      drawn = false;
    },
  };
}

/** Where an update run stands; the last four are final. */
export type UpdatePhase = "starting" | "checking" | "downloading" | "installing" | "restarting" | "ready" | "rolling-back" | "done" | "done-by-hand" | "rolled-back" | "failed";
export const FINAL_PHASES: readonly UpdatePhase[] = ["done", "done-by-hand", "rolled-back", "failed"];

/** The state file of an update run (what the dashboard page polls); `ready` = the new binary is live, the dashboard may restart. */
export interface UpdateRunState {
  /** Missing on a file written by an older version: an update. */
  kind?: UpdateRunKind;
  /** Going back that nobody pressed: the version kept stopping (update.crash.ts). */
  crashed?: true;
  phase: UpdatePhase;
  step: string;
  done: number;
  total: number | null;
  from: string;
  to: string | null;
  pid: number;
  /** An OS service supervises the dashboard, so the run restarts it; false: it was started by hand and the owner restarts it. */
  supervised: boolean;
  error?: string;
  hostLine?: string;
}

/** Progress that also records the run state to a file; `set` changes the phase and fields at once. */
export interface FileProgress extends UpdateProgress {
  set(patch: Partial<UpdateRunState>): void;
}

const FILE_WRITE_MS = 250; // at most about 4 writes a second while downloading

/** Writes `text` to `path` through a temp file so a reader never sees half of it (0600). The pid keeps the dashboard's and the helper's writes apart. */
export function writeStateFile(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, path);
}

/** Progress writing `{phase, step, done, total, …}` to `path`. A failed write is logged and never stops the update. */
export function fileProgress(path: string, initial: UpdateRunState, write: (path: string, text: string) => void = writeStateFile, now: () => number = Date.now): FileProgress {
  let state = initial;
  let last = 0;
  const flush = () => {
    last = now();
    try {
      write(path, JSON.stringify(state));
    } catch (err) {
      console.error(`update: could not write the progress file ${path}: ${(err as Error).message}`);
    }
  };
  flush();
  return {
    set: (patch) => { state = { ...state, ...patch }; flush(); },
    step: (message) => { state = { ...state, step: message }; flush(); },
    download: (done, total) => {
      state = { ...state, done, total };
      if (now() - last >= FILE_WRITE_MS || (total !== null && done >= total)) flush();
    },
    endDownload: () => flush(),
  };
}

/** Progress for the real terminal: honors CLAUDE_MANAGER_QUIET=1 and a non-TTY stderr. */
export const stderrProgress = (): UpdateProgress => createProgress(process.stderr, process.stderr.isTTY === true, process.env.CLAUDE_MANAGER_QUIET === "1");

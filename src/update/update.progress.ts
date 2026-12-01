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

/** Progress for the real terminal: honors CLAUDE_MANAGER_QUIET=1 and a non-TTY stderr. */
export const stderrProgress = (): UpdateProgress => createProgress(process.stderr, process.stderr.isTTY === true, process.env.CLAUDE_MANAGER_QUIET === "1");

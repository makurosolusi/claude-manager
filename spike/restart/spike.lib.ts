// SPIKE: jangan merge ke main. Shared helpers for the restart stdio spike.
import { appendFileSync, readFileSync, writeSync } from "node:fs";

export type Meta = { pid: number; lstart: string };

/** Start time of `pid` as ps prints it, or "" when the pid is gone. */
export const lstart = (pid: number): string =>
  Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)]).stdout.toString().trim();

/** True when `meta.pid` is alive AND is the same process (start time matches), so a reused pid is not adopted. */
export const sameAlive = (m: Meta): boolean => {
  try {
    process.kill(m.pid, 0);
  } catch {
    return false; // ESRCH: gone
  }
  return lstart(m.pid) === m.lstart;
};

/** Writes one JSON line into the FIFO and logs it to in.ndjson (the host's own record of what it sent). */
export const send = (dir: string, fd: number, obj: object): void => {
  const line = `${JSON.stringify(obj)}\n`;
  writeSync(fd, line);
  appendFileSync(`${dir}/in.ndjson`, line);
};

/** Whole lines in `file` from byte `offset`, plus the offset after the last newline (a partial tail is left unread). */
export const readWhole = (file: string, offset: number): { lines: string[]; next: number; partial: string } => {
  const buf = readFileSync(file);
  const chunk = buf.subarray(offset);
  const lastNl = chunk.lastIndexOf(0x0a);
  if (lastNl < 0) return { lines: [], next: offset, partial: chunk.toString() };
  return {
    lines: chunk.subarray(0, lastNl).toString().split("\n"),
    next: offset + lastNl + 1,
    partial: chunk.subarray(lastNl + 1).toString(),
  };
};

/** Polls until `pred` holds or `ms` passes. */
export const until = async (pred: () => boolean, ms: number, step = 10): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await Bun.sleep(step);
  }
  return pred();
};

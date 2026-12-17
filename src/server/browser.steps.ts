import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { emptySignals, foldSignals, type SessionSignals } from "../browser/browser.signals.ts";
import { LEDGER_FILE, parseRows, type LedgerRow } from "../browser/browser.ledger.ts";
import { historySessionDir } from "../browser/browser.paths.ts";

// Reads only the new bytes of each live session's ledger on every dashboard scan, so the steps of an agent reach the
// owner's panel within a second without a poll from the page. It reads synchronously: the scan that calls it is synchronous.

/** More new rows than this in one scan are not sent; the page loads the list again instead. */
export const BSTEP_MAX_ROWS = 50;

export type StepRow = LedgerRow & { n: number };
/** The new rows of one session: `from` is the position of the first, `reset` tells the page to load the list again. */
export interface StepBatch {
  from: number;
  rows: StepRow[];
  reset?: true;
}

interface Tail {
  /** Bytes consumed, always at the end of a whole line. */
  offset: number;
  /** Rows seen so far: the position of the next one. */
  n: number;
  signals: SessionSignals;
}

/** The bytes of the file from `offset`, and the file's size; null when there is no file. */
function readFrom(path: string, offset: number): { bytes: Buffer; size: number } | null {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`read browser ledger ${path}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const size = fstatSync(fd).size;
    const bytes = Buffer.alloc(Math.max(0, size - offset));
    if (bytes.length) readSync(fd, bytes, 0, bytes.length, offset);
    return { bytes, size };
  } finally {
    closeSync(fd);
  }
}

export function createStepTail() {
  const tails = new Map<string, Tail>();

  /** Signals for a session and the rows added since the last call (none on the first call: the page loads the list itself). */
  function poll(id: string): { signals: SessionSignals; step: StepBatch | null } {
    const path = join(historySessionDir(id), LEDGER_FILE);
    let tail = tails.get(id);
    let truncated = false;
    let read = readFrom(path, tail?.offset ?? 0);
    if (tail && read && read.size < tail.offset) {
      truncated = true; // the file was replaced: start over and tell the page
      tail = undefined;
      read = readFrom(path, 0);
    }
    const first = !tail;
    tail ??= { offset: 0, n: 0, signals: emptySignals() };
    tails.set(id, tail);
    if (!read) return { signals: tail.signals, step: null };
    const end = read.bytes.lastIndexOf(0x0a) + 1; // a last line still being written stays for the next scan
    const rows = parseRows(read.bytes.subarray(0, end).toString("utf8"));
    const from = tail.n;
    tail.offset += end;
    tail.n += rows.length;
    for (const row of rows) tail.signals = foldSignals(tail.signals, row);
    if (truncated) return { signals: tail.signals, step: { from: tail.n, rows: [], reset: true } };
    if (first || !rows.length) return { signals: tail.signals, step: null };
    if (rows.length > BSTEP_MAX_ROWS) return { signals: tail.signals, step: { from: tail.n, rows: [], reset: true } };
    return { signals: tail.signals, step: { from, rows: rows.map((r, i) => ({ ...r, n: from + i })) } };
  }

  return {
    poll,
    /** Forgets the sessions that are not in `live`. */
    keep(live: ReadonlySet<string>) {
      for (const id of tails.keys()) if (!live.has(id)) tails.delete(id);
    },
  };
}

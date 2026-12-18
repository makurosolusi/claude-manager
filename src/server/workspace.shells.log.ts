import type { Exit } from "../host/pty.process.ts";
import type { ShellPty } from "./workspace.shells.ts";

// The "terminal" of an agent: not a PTY, only a read-only output log. Commands an agent runs (workspace.shells.run.ts) are separate
// processes whose output is appended here, so the owner watches them in the tab; nothing typed into it reaches any process.

const LOG_COLS = 100;
const LOG_ROWS = 30;
/** Most output a log keeps for a late viewer (the newest). */
export const LOG_KEEP_BYTES = 256 * 1024;

export interface ShellLog {
  pty: ShellPty;
  /** Adds output for the viewers. */
  append: (bytes: Uint8Array) => void;
}

/** A `ShellPty` that has no process: `write` and `resize` do nothing, `pid` is 0 (nothing to signal). */
export function createShellLog(): ShellLog {
  const data = new Set<(d: Uint8Array) => void>();
  let chunks: Uint8Array[] = [];
  let size = 0;
  const pty: ShellPty = {
    pid: 0,
    onData(cb) {
      data.add(cb);
      return () => void data.delete(cb);
    },
    onExit: () => () => {},
    write: () => false,
    resize: () => {},
    snapshot() {
      const all = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) (all.set(c, at), (at += c.byteLength));
      return { data: all, cols: LOG_COLS, rows: LOG_ROWS };
    },
    stop: () => Promise.resolve({ code: 0, signal: null } as Exit),
  };
  return {
    pty,
    append(bytes) {
      if (!bytes.byteLength) return;
      chunks.push(bytes);
      size += bytes.byteLength;
      while (size > LOG_KEEP_BYTES && chunks.length > 1) size -= chunks.shift()!.byteLength;
      data.forEach((cb) => cb(bytes));
    },
  };
}

import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { type ChatIndex, type ChatRow, isBusy } from "./search.index.ts";
import { saidReader, SAID_START, type Said } from "./search.said.ts";

// Keeps the chat index up to date in the dashboard's own thread, in steps so short that no page waits: a step reads a piece of one
// transcript, saves it and lets everything else run. Newest chats first, so what he looks for is usually there within seconds.

/** A step stops starting new lines after this long. */
const STEP_MS = 6;
/** Rest between two steps, for the pages. */
const REST_MS = 5;
/** Between two looks for new messages. */
export const READ_INTERVAL_MS = 5000;
const CHUNK_BYTES = 256 * 1024;
/** A longer line (a message with many large pictures) is left out rather than read whole. */
const LINE_MAX_BYTES = 8 * 1024 * 1024;
/** Messages of a deleted chat cleared per step. */
const SWEEP_ROWS = 100;
const NEWLINE = 0x0a;

interface Log { session: string; path: string; size: number; inode: number; mtime: number }
export interface PassStats { read: number; dropped: number; steps: number; /** The longest the thread was held at once, in ms. */ longestMs: number }

/** The names in a folder; none when it is a file, or gone. */
function namesIn(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (err) {
    if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return [];
    throw new Error(`list ${dir}: ${(err as Error).message}`, { cause: err });
  }
}

const rest = () => new Promise<void>((done) => setTimeout(done, REST_MS));

/** One piece of a transcript from `from`, grown until it holds a whole line; `end` is just past its last one (0: no line ends in it). */
function readPiece(fd: number, from: number, size: number): { bytes: Buffer; end: number } {
  for (let want = CHUNK_BYTES; ; want *= 4) {
    const bytes = Buffer.allocUnsafe(Math.min(want, size - from));
    const got = bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, from));
    const end = got.lastIndexOf(NEWLINE) + 1;
    if (end > 0 || from + got.length >= size || want >= LINE_MAX_BYTES) return { bytes: got, end };
  }
}

export class ChatReader {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  constructor(private readonly ix: ChatIndex, private readonly log: (line: string) => void = (l) => console.warn(l)) {}

  /** Reads now and then every READ_INTERVAL_MS until `stop`. */
  start(): void {
    const again = async () => {
      try {
        await this.pass();
      } catch (err) {
        if (!isBusy(err)) this.recover(err as Error); // busy: another dashboard is writing, its rows are ours too
      }
      if (!this.stopped) this.timer = setTimeout(() => void again(), READ_INTERVAL_MS);
    };
    void again();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** The index broke while in use: it is only a cache, so start it again. */
  recover(err: Error): void {
    if (this.stopped) return;
    this.log(`chat search: the index failed: ${err.message}`);
    if (!/SQLITE_(CORRUPT|NOTADB|IOERR)|malformed|not a database/i.test(`${(err as { code?: string }).code} ${err.message}`)) return;
    try {
      this.ix.reset();
    } catch (e) {
      this.log(`chat search: the index could not be started again: ${(e as Error).message}`);
    }
  }

  /** One look at every transcript: new messages are read, chats that are gone are dropped. */
  async pass(): Promise<PassStats> {
    const stats: PassStats = { read: 0, dropped: 0, steps: 0, longestMs: 0 };
    let from = performance.now();
    /** Ends a step once it has run STEP_MS (or `now`). */
    const breathe = async (now = false) => {
      const ms = performance.now() - from;
      if (!now && ms < STEP_MS) return;
      stats.steps++;
      stats.longestMs = Math.max(stats.longestMs, ms);
      await rest();
      from = performance.now();
    };
    const logs = new Map<string, Log>();
    const root = join(claudeDir(), "projects");
    for (const dir of namesIn(root)) {
      for (const name of namesIn(join(root, dir))) {
        const session = basename(name, ".jsonl");
        if (!name.endsWith(".jsonl") || !isSafeSessionId(session)) continue; // a worker's transcript lies deeper: not his chat
        const path = join(root, dir, name);
        const st = statSync(path, { throwIfNoEntry: false });
        const seen = logs.get(session);
        if (st && (!seen || st.mtimeMs > seen.mtime)) logs.set(session, { session, path, size: st.size, inode: st.ino, mtime: st.mtimeMs });
        await breathe();
      }
    }
    const known = new Map(this.ix.chats().map((c) => [c.session, c]));
    await breathe();
    for (const c of known.values()) {
      const log = logs.get(c.session);
      if (log && log.path === c.path && log.inode === c.inode && log.size >= c.offset) continue;
      this.ix.drop(c.session); // deleted, moved, or written anew: read from the start next time round
      known.delete(c.session);
      stats.dropped++;
      await breathe();
    }
    while (!this.stopped && this.ix.sweep(SWEEP_ROWS)) await breathe(true);
    for (const l of [...logs.values()].sort((a, b) => b.mtime - a.mtime)) {
      if (this.stopped) return stats;
      const row = known.get(l.session);
      if (row && row.offset >= l.size) continue;
      stats.read += await this.readChat(l, row, breathe);
    }
    if (!this.stopped && !this.ix.complete) this.ix.setComplete();
    await breathe(true);
    return stats;
  }

  private async readChat(l: Log, row: ChatRow | undefined, breathe: (now?: boolean) => Promise<void>): Promise<number> {
    let fd: number;
    try {
      fd = openSync(l.path, "r");
    } catch (err) {
      this.log(`chat search: ${l.session} not read: ${(err as Error).message}`); // deleted this moment: the next pass drops it
      return 0;
    }
    try {
      const reader = saidReader(row ? { near: row.near, outside: row.outside === 1 } : SAID_START);
      let at = row?.offset ?? 0;
      let count = 0;
      /** Inside a line longer than LINE_MAX_BYTES: its rest is passed over. */
      let skipping = false;
      while (at < l.size && !this.stopped) {
        const began = performance.now();
        const { bytes, end } = readPiece(fd, at, l.size);
        if (!bytes.length) break;
        if (end === 0) {
          if (at + bytes.length >= l.size) break; // still being written
          skipping = true;
          at += bytes.length; // saved only with the next whole line, so a restart in between reads the long line again
          await breathe(true);
          continue;
        }
        const said: Said[] = [];
        const from = row?.offset ?? 0;
        let pos = skipping ? bytes.indexOf(NEWLINE) + 1 : 0;
        skipping = false;
        while (pos < end) {
          const nl = bytes.indexOf(NEWLINE, pos);
          const got = reader.take(bytes.subarray(pos, nl), at + pos);
          if (got) said.push(got);
          pos = nl + 1;
          if (performance.now() - began >= STEP_MS) break;
        }
        if (!this.ix.add({ session: l.session, path: l.path, inode: l.inode, cwd: reader.cwd(), from }, at + pos, reader.state(), said)) return count;
        at += pos;
        row = { n: 0, session: l.session, path: l.path, inode: l.inode, offset: at, cwd: null, near: null, outside: 0 };
        count += said.length;
        await breathe(said.length > 0);
        // To the end each time: left behind, FTS5 would do it all at once inside a save.
        while (said.length && !this.stopped && this.ix.merge()) await breathe(true);
      }
      return count;
    } finally {
      closeSync(fd);
    }
  }
}

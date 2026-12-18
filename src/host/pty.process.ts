import { hidden } from "../machine/process.group.ts";
import type { Subprocess, Terminal } from "bun";
import { classifyExit, emit, signalGroup, spawnFailure, within, type Exit } from "./chat.lines.ts";

export type { Exit } from "./chat.lines.ts";

/** Terminal type the TUI is told it runs in (spike S1). */
export const PTY_TERM_NAME = "xterm-256color";
/** Bytes of raw PTY output kept for late viewers. */
export const PTY_SCROLLBACK_BYTES = 256 * 1024;
/** Largest slice handed to the PTY per write (see `write` for why slices don't wait for `drain`). */
export const PTY_WRITE_CHUNK_BYTES = 64 * 1024;
/** Characters of ANSI-stripped scrollback kept as the exit report's `stderrTail`. */
export const PTY_EXIT_TAIL_CHARS = 8192;
/** How long the exit report waits for PTY EOF once the child is gone (a grandchild may hold the PTY open). */
export const PTY_DRAIN_AFTER_EXIT_MS = 1_000;
/**
 * The resume-refusal markers (missing transcript, background session) count only in the first output chunk, in output
 * within this long of the spawn, or as the last non-blank line: later screen text is the conversation, which may quote them.
 */
export const RESUME_MARKER_WINDOW_MS = 5_000;
/** Stop sequence (spike S4): Ctrl-C, pause, Ctrl-C (TUI exits 0 in about 1.3 s), then SIGTERM, then SIGKILL the group. */
export const STOP_CTRL_C_GAP_MS = 200;
export const STOP_SIGTERM_AFTER_MS = 3_000;
export const STOP_SIGKILL_AFTER_MS = 3_000;

const CTRL_C = "\x03";

export interface PtyStopTimeouts {
  ctrlCGapMs: number;
  sigtermAfterMs: number;
  sigkillAfterMs: number;
}

export interface PtySpawnOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  cols: number;
  rows: number;
  /** Test hook: shorter stop waits. */
  stopTimeouts?: Partial<PtyStopTimeouts>;
  /** Test hook: replaces `RESUME_MARKER_WINDOW_MS`. */
  markerWindowMs?: number;
}

/** The text the exit markers are looked for in: the early output plus the last non-blank line of the tail. Pure. */
export const markerText = (early: string, tail: string) => `${early}\n${tail.split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? ""}`;

/** Strips CSI, OSC, DCS and two-byte ESC sequences plus control characters, C0 and C1 (U+0080-U+009F) (keeps newlines). Pure. */
export const stripAnsi = (s: string) =>
  s
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1bP[^\x1b]*\x1b\\/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, " ")
    .replace(/\x1b[@-_]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");

/** Byte ring of raw output; keeps exactly the newest `max` bytes. */
class ByteRing {
  private chunks: Uint8Array[] = [];
  private bytes = 0;
  constructor(private readonly max: number) {}

  push(d: Uint8Array): void {
    this.chunks.push(d.slice()); // Bun may reuse the callback buffer
    this.bytes += d.byteLength;
    while (this.bytes - this.chunks[0]!.byteLength >= this.max) this.bytes -= this.chunks.shift()!.byteLength;
    const over = this.bytes - this.max;
    if (over > 0) {
      this.chunks[0] = this.chunks[0]!.subarray(over);
      this.bytes -= over;
    }
  }

  // ponytail: the cut can land inside an escape sequence; xterm.js resyncs on the next one.
  concat(): Uint8Array {
    const out = new Uint8Array(this.bytes);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.byteLength;
    }
    return out;
  }
}

/** One interactive claude TUI on a Bun PTY: raw bytes in and out, a scrollback ring, resize and a staged stop. */
export class PtyProcess {
  /** Resolves once the child exited and the PTY reached EOF (or `PTY_DRAIN_AFTER_EXIT_MS` passed). */
  readonly exited: Promise<Exit>;
  private readonly proc: Subprocess;
  private readonly spawnedAt = Date.now();
  private readonly markerWindowMs: number;
  private readonly earlyDec = new TextDecoder();
  private early = ""; // output of the marker window, capped
  private chunks = 0;
  private readonly term: Terminal;
  private readonly t: PtyStopTimeouts;
  private readonly ring = new ByteRing(PTY_SCROLLBACK_BYTES);
  private readonly dataCbs = new Set<(d: Uint8Array) => void>();
  private readonly exitCbs = new Set<(exit: Exit) => void>();
  private cols: number;
  private rows: number;
  private stopping = false;
  private stopPromise: Promise<Exit> | null = null;
  private result: Exit | null = null;

  static spawn(cmd: string[], opts: PtySpawnOptions): PtyProcess {
    return new PtyProcess(cmd, opts);
  }

  private constructor(cmd: string[], opts: PtySpawnOptions) {
    this.cols = opts.cols;
    this.rows = opts.rows;
    this.markerWindowMs = opts.markerWindowMs ?? RESUME_MARKER_WINDOW_MS;
    this.t = { ctrlCGapMs: STOP_CTRL_C_GAP_MS, sigtermAfterMs: STOP_SIGTERM_AFTER_MS, sigkillAfterMs: STOP_SIGKILL_AFTER_MS, ...opts.stopTimeouts };
    let eof!: () => void;
    const ptyEof = new Promise<void>((r) => (eof = r));
    let proc: Subprocess;
    try {
      proc = Bun.spawn(cmd, {
        cwd: opts.cwd,
        env: { ...opts.env, TERM: PTY_TERM_NAME },
        ...hidden(),
        terminal: {
          cols: opts.cols, rows: opts.rows, name: PTY_TERM_NAME,
          data: (_t, d) => this.onOutput(d),
          exit: () => eof(),
        },
      });
    } catch (err) {
      throw spawnFailure("pty", cmd, opts.cwd, err);
    }
    const term = proc.terminal!;
    this.proc = proc;
    this.term = term;
    this.exited = (async () => {
      await proc.exited;
      if ((await within(ptyEof, PTY_DRAIN_AFTER_EXIT_MS)) === "timeout") console.error(`pty: pid ${proc.pid} exited but its PTY is still open; reporting the exit`);
      if (!term.closed) term.close();
      const tail = stripAnsi(new TextDecoder().decode(this.ring.concat())).slice(-PTY_EXIT_TAIL_CHARS);
      const sig = proc.signalCode;
      const exit: Exit = {
        code: proc.exitCode,
        signal: sig == null ? null : String(sig),
        reason: classifyExit(proc.exitCode, markerText(stripAnsi(this.early), tail), { stopping: this.stopping, interruptSignalled: false }),
        stderrTail: tail,
      };
      this.result = exit;
      emit(this.exitCbs, exit);
      return exit;
    })();
  }

  get pid(): number {
    return this.proc.pid;
  }

  onData(cb: (d: Uint8Array) => void): () => void {
    this.dataCbs.add(cb);
    return () => this.dataCbs.delete(cb);
  }

  /** `cb` runs once on exit. Registered after exit, it runs on the next microtask. */
  onExit(cb: (exit: Exit) => void): () => void {
    const r = this.result;
    if (r) queueMicrotask(() => emit(new Set([cb]), r));
    else this.exitCbs.add(cb);
    return () => this.exitCbs.delete(cb);
  }

  /**
   * Writes raw input bytes in `PTY_WRITE_CHUNK_BYTES` slices. False once the PTY closed.
   * Workaround (Bun 1.4.2): `Terminal.write` accepts every byte and buffers the rest itself, but a write issued from
   * (or just after) its `drain` callback stalls for good in about half of the runs (1 MiB test, 7 of 12 runs stuck at a
   * 64 KiB boundary), while writes not gated on `drain` never lost a byte. So the slices go straight to Bun's buffer.
   * Gate on `drain` again once a Bun release fixes the stalled writer.
   */
  write(bytes: Uint8Array | string): boolean {
    if (this.result || this.term.closed) return false;
    const b = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
    for (let i = 0; i < b.byteLength; i += PTY_WRITE_CHUNK_BYTES) this.term.write(b.subarray(i, i + PTY_WRITE_CHUNK_BYTES));
    return true;
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    if (!this.term.closed) this.term.resize(cols, rows);
  }

  /** Raw scrollback (newest `PTY_SCROLLBACK_BYTES`) and the current size, for a late viewer. */
  snapshot(): { data: Uint8Array; cols: number; rows: number } {
    return { data: this.ring.concat(), cols: this.cols, rows: this.rows };
  }

  /** Ctrl-C twice, then SIGTERM, then SIGKILL to the process group, each after its wait. Idempotent; always settles. */
  stop(): Promise<Exit> {
    this.stopPromise ??= (async () => {
      this.stopping = true;
      if (this.result) return this.result;
      this.rawWrite(CTRL_C);
      if ((await this.race(this.t.ctrlCGapMs)) === "exited") return this.exited;
      this.rawWrite(CTRL_C);
      const steps = [["SIGTERM", this.t.sigtermAfterMs], ["SIGKILL", this.t.sigkillAfterMs]] as const;
      for (const [sig, ms] of steps) {
        if ((await this.race(ms)) === "exited") return this.exited;
        signalGroup(this.pid, sig);
      }
      return this.exited;
    })();
    return this.stopPromise;
  }

  private race(ms: number): Promise<"exited" | "timeout"> {
    return within(this.proc.exited.then(() => "exited" as const), ms);
  }

  private rawWrite(s: string): void {
    if (!this.term.closed) this.term.write(s);
  }

  private onOutput(d: Uint8Array): void {
    if ((this.chunks++ === 0 || Date.now() - this.spawnedAt < this.markerWindowMs) && this.early.length < PTY_EXIT_TAIL_CHARS) {
      this.early = (this.early + this.earlyDec.decode(d, { stream: true })).slice(0, PTY_EXIT_TAIL_CHARS);
    }
    this.ring.push(d);
    emit(this.dataCbs, d);
  }
}

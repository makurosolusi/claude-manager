import type { Subprocess } from "bun";
import { mapLine, newMapState, type ToolUse, type UiEvent } from "./chat.events.ts";
import { parsePermissionRequest, permissionResponse, type PermissionRequest, type PermissionResult } from "./chat.permission.ts";
import { Ring } from "./chat.ring.ts";

/** Stop sequence (spec §5.3): close stdin, SIGINT after this long, then SIGTERM after this long. */
export const STOP_SIGINT_AFTER_MS = 10_000;
export const STOP_SIGTERM_AFTER_MS = 5_000;
/** How long `interrupt()` waits for the control_response ack before falling back to SIGINT. */
export const INTERRUPT_ACK_MS = 3_000;
/** Characters of stderr kept for the exit report. */
export const STDERR_TAIL_MAX = 8192;
/** Max user message (spec §5.3). */
export const USER_MESSAGE_MAX_BYTES = 32 * 1024;
/** Stable stderr prefixes (spike F3d, F13). */
export const MISSING_TRANSCRIPT_MARKER = "No conversation found with session ID:";
export const BG_SESSION_MARKER = "running in the background (";

export type ExitReason = "ok" | "missing-transcript" | "bg-session" | "crash" | "stopped" | "interrupted";

/** How a chat child ended. `code` is null when a signal ended it. */
export interface Exit {
  code: number | null;
  signal: string | null;
  reason: ExitReason;
  stderrTail: string;
}

export interface ChatTimeouts {
  sigintAfterMs: number;
  sigtermAfterMs: number;
  interruptAckMs: number;
}

export interface ChatSpawnOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  timeouts?: Partial<ChatTimeouts>;
}

/** Classifies an exit. Stderr markers win over our own stop, which wins over an interrupt signal. Pure. */
export function classifyExit(code: number | null, stderrTail: string, f: { stopping: boolean; interruptSignalled: boolean }): ExitReason {
  if (stderrTail.includes(MISSING_TRANSCRIPT_MARKER)) return "missing-transcript";
  if (stderrTail.includes(BG_SESSION_MARKER)) return "bg-session";
  if (f.stopping) return "stopped";
  if (f.interruptSignalled) return "interrupted";
  return code === 0 ? "ok" : "crash";
}

/** Splits a byte stream into non-empty lines; handles chunk splits inside lines and multi-byte characters. */
export function createLineSplitter(onLine: (line: string) => void) {
  const dec = new TextDecoder();
  let buf = "";
  let scanFrom = 0; // no newline before this offset; avoids rescanning a long partial line
  const flush = (s: string) => s.trim() && onLine(s);
  return {
    push(chunk: Uint8Array) {
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n", scanFrom)) >= 0) {
        flush(buf.slice(0, i));
        buf = buf.slice(i + 1);
        scanFrom = 0;
      }
      scanFrom = buf.length;
    },
    end() {
      flush(buf + dec.decode());
      buf = "";
      scanFrom = 0;
    },
  };
}

type Json = Record<string, any>;

function spawnChild(cmd: string[], opts: ChatSpawnOptions): Subprocess<"pipe", "pipe", "pipe"> {
  try {
    return Bun.spawn(cmd, { cwd: opts.cwd, env: opts.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  } catch (err) {
    throw new Error(`chat: failed to start ${cmd[0]} in ${opts.cwd}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function emit<A extends unknown[]>(cbs: Set<(...a: A) => void>, ...args: A): void {
  for (const cb of cbs) {
    try {
      cb(...args);
    } catch (err) {
      console.error(`chat: a subscriber threw: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** One `claude -p` stream-json child (spec §5): NDJSON in, UI events out, stdio approvals, interrupt and stop. */
export class ChatProcess {
  readonly ring = new Ring();
  readonly mapState = newMapState();
  /** Resolves once the child exited and stdout/stderr are drained. */
  readonly exited: Promise<Exit>;
  private readonly proc: Subprocess<"pipe", "pipe", "pipe">;
  private readonly t: ChatTimeouts;
  private readonly eventCbs = new Set<(e: UiEvent) => void>();
  private readonly exitCbs = new Set<(exit: Exit, openCalls: ToolUse[]) => void>();
  private readonly permCbs = new Set<(req: PermissionRequest) => void>();
  private readonly pending = new Map<string, PermissionRequest>();
  private readonly acks = new Map<string, () => void>();
  private capabilities: string[] | null = null;
  private stdinOpen = true;
  private stopping = false;
  private interruptSignalled = false;
  private stopPromise: Promise<Exit> | null = null;
  private stderrTail = "";
  private seq = 0;
  private result: { exit: Exit; openCalls: ToolUse[] } | null = null;

  static spawn(cmd: string[], opts: ChatSpawnOptions): ChatProcess {
    return new ChatProcess(cmd, opts);
  }

  private constructor(cmd: string[], opts: ChatSpawnOptions) {
    this.t = { sigintAfterMs: STOP_SIGINT_AFTER_MS, sigtermAfterMs: STOP_SIGTERM_AFTER_MS, interruptAckMs: INTERRUPT_ACK_MS, ...opts.timeouts };
    const proc = (this.proc = spawnChild(cmd, opts));
    const drained = Promise.all([this.readStdout(), this.readStderr()]);
    this.exited = (async () => {
      await proc.exited;
      await drained;
      const sig = proc.signalCode;
      const exit: Exit = {
        code: proc.exitCode,
        signal: sig == null ? null : String(sig),
        reason: classifyExit(proc.exitCode, this.stderrTail, { stopping: this.stopping, interruptSignalled: this.interruptSignalled }),
        stderrTail: this.stderrTail,
      };
      this.stdinOpen = false;
      this.pending.clear();
      this.result = { exit, openCalls: this.ring.openToolCalls() };
      emit(this.exitCbs, exit, this.result.openCalls);
      return exit;
    })();
  }

  get pid(): number {
    return this.proc.pid;
  }

  onEvent(cb: (e: UiEvent) => void): () => void {
    this.eventCbs.add(cb);
    return () => this.eventCbs.delete(cb);
  }

  /** `cb` runs once on exit, with tool calls left without a result. Registered after exit, it runs on the next tick. */
  onExit(cb: (exit: Exit, openCalls: ToolUse[]) => void): () => void {
    const r = this.result;
    if (r) queueMicrotask(() => emit(new Set([cb]), r.exit, r.openCalls));
    else this.exitCbs.add(cb);
    return () => this.exitCbs.delete(cb);
  }

  onPermission(cb: (req: PermissionRequest) => void): () => void {
    this.permCbs.add(cb);
    return () => this.permCbs.delete(cb);
  }

  /** Approvals the CLI is waiting on. */
  pendingPermissions(): PermissionRequest[] {
    return [...this.pending.values()];
  }

  /** Sends one user turn. Never waits for `init` (the CLI emits it only after this line, spike F2). */
  send(text: string, uuid: string): void {
    const bytes = Buffer.byteLength(text);
    if (bytes > USER_MESSAGE_MAX_BYTES) throw new Error(`chat: message ${uuid} is ${bytes} bytes; the limit is ${USER_MESSAGE_MAX_BYTES}`);
    this.write({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, uuid });
  }

  /** Answers a pending approval. False when it is not pending (already answered, or the child exited). */
  answerPermission(requestId: string, result: PermissionResult): boolean {
    const req = this.pending.get(requestId);
    if (!req) return false;
    this.write(permissionResponse(req, result));
    this.pending.delete(requestId);
    return true;
  }

  /**
   * Interrupts the running turn with the control message, or SIGINT when `init` lacked `interrupt_receipt_v1`
   * or no ack came within `interruptAckMs`.
   */
  async interrupt(): Promise<"ack" | "signal" | "exited"> {
    if (this.result || !this.stdinOpen) return "exited";
    if (!this.capabilities || this.capabilities.includes("interrupt_receipt_v1")) {
      const id = `cm-interrupt-${++this.seq}`;
      const acked = new Promise<"ack">((r) => this.acks.set(id, () => r("ack")));
      this.write({ type: "control_request", request_id: id, request: { subtype: "interrupt" } });
      const got = await this.race(acked, this.t.interruptAckMs);
      this.acks.delete(id);
      if (got === "ack") return "ack";
      if (got === "exited") return "exited";
    }
    this.interruptSignalled = true;
    this.proc.kill("SIGINT");
    return "signal";
  }

  /** Close stdin, then SIGINT after `sigintAfterMs`, then SIGTERM after `sigtermAfterMs`. Idempotent. */
  stop(): Promise<Exit> {
    this.stopPromise ??= (async () => {
      this.stopping = true;
      this.closeStdin();
      if ((await this.race(null, this.t.sigintAfterMs)) === "exited") return this.exited;
      this.proc.kill("SIGINT");
      if ((await this.race(null, this.t.sigtermAfterMs)) === "exited") return this.exited;
      this.proc.kill("SIGTERM");
      return this.exited;
    })();
    return this.stopPromise;
  }

  /** Resolves with "exited", `p`'s value, or "timeout" after `ms`, whichever is first. */
  private async race<T>(p: Promise<T> | null, ms: number): Promise<T | "exited" | "timeout"> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), ms)));
    const all: Promise<T | "exited" | "timeout">[] = [this.exited.then(() => "exited" as const), timeout];
    if (p) all.unshift(p);
    const got = await Promise.race(all);
    clearTimeout(timer);
    return got;
  }

  private write(msg: Json): void {
    if (!this.stdinOpen) throw new Error(`chat: cannot write ${msg.type} to pid ${this.proc.pid}: stdin is closed`);
    this.proc.stdin.write(JSON.stringify(msg) + "\n");
    this.proc.stdin.flush();
  }

  private closeStdin(): void {
    if (!this.stdinOpen) return;
    this.stdinOpen = false;
    this.proc.stdin.end();
  }

  private handle(line: string): void {
    let m: Json;
    try {
      m = JSON.parse(line);
    } catch {
      this.mapState.unknown++; // a non-JSON stdout line is dropped like an unknown type
      return;
    }
    const req = parsePermissionRequest(m);
    if (req) {
      this.pending.set(req.requestId, req);
      emit(this.permCbs, req);
      return;
    }
    if (m.type === "control_request" && this.stdinOpen) {
      // Unhandled control requests get an error so the CLI never waits on us.
      const error = `claude-manager does not handle control request ${String(m.request?.subtype)}`;
      this.write({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error } });
      return;
    }
    if (m.type === "control_response") this.acks.get(String(m.response?.request_id))?.();
    const ev = mapLine(m, this.mapState);
    if (!ev) return;
    if (ev.type === "meta") this.capabilities = ev.capabilities;
    this.ring.push(ev);
    emit(this.eventCbs, ev);
  }

  private async readStdout(): Promise<void> {
    const split = createLineSplitter((l) => {
      try {
        this.handle(l);
      } catch (err) {
        // A failed reply write (child gone) must not stop draining stdout; the exit report follows.
        console.error(`chat: pid ${this.proc.pid}: handling a stdout line failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    for await (const chunk of this.proc.stdout) split.push(chunk);
    split.end();
  }

  private async readStderr(): Promise<void> {
    const dec = new TextDecoder();
    for await (const chunk of this.proc.stderr) {
      this.stderrTail = (this.stderrTail + dec.decode(chunk, { stream: true })).slice(-STDERR_TAIL_MAX);
    }
  }
}

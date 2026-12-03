import type { Subprocess } from "bun";
import { existsSync } from "node:fs";
import { CliError } from "../cli.error.ts";

// Helpers of the chat child: spawning, subscriber fan-out, stdout line splitting, exit classification, group signals
// and timeouts.

/** `CliError.code` of a start that failed because the Claude binary is not on PATH. */
export const CLAUDE_MISSING = "claude-missing";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const errCode = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

/**
 * The error for a child that would not start. A missing binary (not on PATH) or folder is the owner's setup, not a host
 * fault, so it is a 409 with the same message instead of a 500.
 */
export function spawnFailure(what: "chat" | "pty", cmd: string[], cwd: string, err: unknown): Error {
  const text = `${what}: failed to start ${cmd[0]} in ${cwd}: ${msg(err)}`;
  // The folder exists, so the missing thing is the binary: the UI offers "install Claude Code" from this code.
  return errCode(err) === "ENOENT" ? new CliError(text, 1, "conflict", existsSync(cwd) ? CLAUDE_MISSING : undefined) : new Error(text);
}

/** Starts the child with piped stdio in its own process group; a spawn failure throws with the binary and cwd. */
export function spawnChild(cmd: string[], cwd: string, env: Record<string, string | undefined>): Subprocess<"pipe", "pipe", "pipe"> {
  try {
    // detached: its own process group, so a stop reaches the tools it started, and the host's terminal signals don't.
    return Bun.spawn(cmd, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true });
  } catch (err) {
    throw spawnFailure("chat", cmd, cwd, err);
  }
}

/** Calls every subscriber; one that throws is logged and the rest still run. */
export function emit<A extends unknown[]>(cbs: Set<(...a: A) => void>, ...args: A): void {
  for (const cb of cbs) {
    try {
      cb(...args);
    } catch (err) {
      console.error(`chat: a subscriber threw: ${msg(err)}`);
    }
  }
}

/**
 * Sends `sig` to the process group `pid` leads (chat children spawn detached, so their tool subprocesses share it),
 * falling back to `pid` alone. False when neither exists any more; other failures are logged.
 */
export function signalGroup(pid: number, sig: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, sig);
    return true;
  } catch (err) {
    if (errCode(err) !== "ESRCH" && errCode(err) !== "EPERM") console.error(`chat: ${sig} to process group ${pid} failed: ${msg(err)}`);
  }
  try {
    process.kill(pid, sig);
    return true;
  } catch (err) {
    if (errCode(err) !== "ESRCH") console.error(`chat: ${sig} to pid ${pid} failed: ${msg(err)}`);
    return false;
  }
}

/** Resolves with `p`'s value, or "timeout" after `ms`. */
export async function within<T>(p: Promise<T>, ms: number): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), ms)));
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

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

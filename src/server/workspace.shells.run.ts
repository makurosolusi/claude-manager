import { stripAnsi } from "../host/pty.process.ts";
import { ownGroup, signalGroupOnly } from "../machine/process.group.ts";

// One command an agent runs: its own `bash` process (argv, never typed into a shell), no rc files, stdin closed, a fresh environment,
// a timeout that ends its process group, and capped output. Nothing carries over from one run to the next.

export const RUN_TIMEOUT_DEFAULT_S = 120;
export const RUN_TIMEOUT_MAX_S = 600;
/** Output sent to the viewers per run; the rest is dropped (the process keeps running to its end). */
export const RUN_VIEW_MAX = 256 * 1024;
/** The last characters of a run's output, for the answer to the agent. */
export const RUN_TAIL_CHARS = 16 * 1024;
const BASH = "/bin/bash";
const UTF8 = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8"; // macOS has no C.UTF-8
const KILL_AFTER_MS = 2000;
const DRAIN_MS = 300; // after the process ends, how long its pipes may stay open (a background child holds them)
const KEEP_ENV = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "SHELL"] as const;

export interface RunResult { exitCode: number | null; signal: string | null; timedOut: boolean; truncated: boolean; output: string }
export interface RunHandle { done: Promise<RunResult>; /** Ends the command (SIGTERM to its group, SIGKILL after a moment; at once with `now`, for a dashboard that is closing). */ abort: (now?: boolean) => void }

/** What the run's process sees: a few plain variables, not the dashboard's own (tokens, BASH_ENV and the like stay out). */
export function runEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = { TERM: "dumb", LANG: UTF8, LC_ALL: UTF8 };
  for (const k of KEEP_ENV) if (env[k]) out[k] = env[k]!;
  return out;
}

/** Output for a viewer: no escape sequences and no control characters (C0 or C1) but line breaks and tabs (a command can print any bytes). Pure. */
export const viewText = (s: string): string => stripAnsi(s);

/**
 * Starts `/bin/bash --norc --noprofile -c <command>` in `cwd`. `onText` gets the cleaned output as it comes (line breaks as `\r\n`, for a
 * terminal view) and returns false when nobody is watching any more, which ends the command.
 */
export function startRun(o: { command: string; cwd: string; timeoutMs: number; onText: (text: string) => boolean }): RunHandle {
  const proc = Bun.spawn([BASH, "--norc", "--noprofile", "-c", o.command], { cwd: o.cwd, env: runEnv(), stdin: "ignore", stdout: "pipe", stderr: "pipe", ...ownGroup() });
  let timedOut = false;
  let truncated = false;
  let sent = 0;
  let tail = "";
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  // Group only: once the leader is reaped its pid may be another process's, so there is no fallback to the pid itself.
  const abort = (now = false) => {
    signalGroupOnly(proc.pid, now ? "SIGKILL" : "SIGTERM");
    if (!now) killTimer ??= setTimeout(() => signalGroupOnly(proc.pid, "SIGKILL"), KILL_AFTER_MS);
  };
  const timer = setTimeout(() => ((timedOut = true), abort()), o.timeoutMs);

  const emit = (raw: string) => {
    const clean = viewText(raw);
    if (!clean) return;
    tail = (tail + clean).slice(-RUN_TAIL_CHARS);
    if (sent >= RUN_VIEW_MAX) {
      truncated = true; // a chunk that ended exactly at the cap leaves the next one here: it is dropped, so say so
      return;
    }
    sent += clean.length;
    const over = sent > RUN_VIEW_MAX;
    if (over) truncated = true;
    if (!o.onText((over ? `${clean.slice(0, clean.length - (sent - RUN_VIEW_MAX))}\n[output truncated]\n` : clean).replaceAll("\n", "\r\n"))) abort();
  };
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader();
    readers.push(reader);
    const decoder = new TextDecoder(); // invalid bytes become U+FFFD, never an error
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        emit(decoder.decode(value, { stream: true }));
      }
    } catch {
      // The reader was cancelled after the drain wait below: the command is over, its output is complete.
    }
  };
  const pumps = Promise.all([pump(proc.stdout), pump(proc.stderr)]);

  const done = (async (): Promise<RunResult> => {
    const exitCode = await proc.exited;
    await Promise.race([pumps, Bun.sleep(DRAIN_MS)]);
    signalGroupOnly(proc.pid, "SIGKILL"); // a background child left behind ends with its command
    for (const r of readers) void r.cancel().catch(() => undefined); // already closed: nothing to cancel
    clearTimeout(timer);
    clearTimeout(killTimer);
    return { exitCode: proc.signalCode ? null : exitCode, signal: typeof proc.signalCode === "string" ? proc.signalCode : null, timedOut, truncated, output: tail };
  })();
  return { done, abort };
}

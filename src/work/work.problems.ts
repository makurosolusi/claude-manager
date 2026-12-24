import { homedir } from "node:os";
import { redactSecrets } from "../policy/secret.redact.ts";
import { appendWork, workLogPath } from "./work.log.ts";

// Errors that otherwise only reach a console nobody reads, kept as "problem" items of the work log (docs/plans/work-log.md T4).
// console.warn counts too: in the dashboard and host it is only used for something that failed, was ignored or is
// unavailable, while start-up and progress lines use console.log. Installed only by `dashboard` and `host serve`.

/** A repeat of one text is written at most this often; the last count is written when this much time has passed. */
export const PROBLEM_GAP_MS = 60_000;
/** Different texts kept per hour; further ones are dropped until the next hour. */
export const PROBLEM_TEXTS_PER_HOUR = 50;
const HOUR_MS = 60 * 60_000;
const TEXT_MAX = 200;
/** Longest input the clean-up reads, so a huge message costs a busy loop no more than a long one. */
const SCAN_MAX = 2000;
/** Lines about other people's machines: what follows the subject can quote their messages, so it is left out. */
const PRIVATE_SUBJECT = /\b(people chat|peers?)\b/i;

export interface ProblemLogOptions {
  console?: Pick<Console, "error" | "warn">;
  path?: string;
  now?: () => number;
  gapMs?: number;
}

interface Entry { id: string; at: string; text: string; times: number; written: number; wroteAt: number }

let note: ((raw: string) => void) | null = null;

/** Records one problem line; does nothing in a process that did not install the log. */
export const noteProblem = (raw: string): void => note?.(raw);

function clean(raw: string): string {
  const first = raw.slice(0, SCAN_MAX).split("\n").find((l) => l.trim()) ?? "";
  let text = redactSecrets(first)
    .replaceAll(homedir(), "~")
    .replace(/(\/(Users|home)|[A-Za-z]:\\Users)[/\\][^/\\\s:"']+/g, "~")
    .replace(/\s*\(at .*$/, "")
    .split("; dropped:")[0]!
    .replace(/^\s*error:\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (PRIVATE_SUBJECT.test(text)) text = text.split(": ").slice(0, 2).join(": ");
  return text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX - 1)}…` : text;
}

/** Same problem with another number, id or time. */
const keyOf = (text: string) => text.replace(/[\w-]*\d[\w-]*/g, "#");

/** An object argument can hold private data, so only an error's message and plain values are read. */
const argText = (a: unknown) => (a instanceof Error ? a.message : typeof a === "object" && a !== null ? "[details]" : String(a));

/**
 * Wraps console.error and console.warn (both still print as before) and takes `noteProblem` lines. Returns the undo,
 * which writes the pending counts first.
 */
export function installProblemLog(where: "dashboard" | "host", opts: ProblemLogOptions = {}): () => void {
  // Under test only an injected console is wrapped: a test that runs a command must not take over the runner's.
  if (note || (!opts.console && process.env.NODE_ENV === "test")) return () => {};
  const target = opts.console ?? console;
  const { error, warn } = target;
  const path = opts.path ?? workLogPath();
  const now = opts.now ?? Date.now;
  const gap = opts.gapMs ?? PROBLEM_GAP_MS;
  const entries = new Map<string, Entry>();
  let hourStart = now();
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let busy = false;
  let reported = false;

  const write = (e: Entry, t: number): void => {
    e.written = e.times;
    e.wroteAt = t;
    try {
      appendWork({ id: e.id, kind: "problem", at: e.at, where, text: e.text, times: e.times }, path, t);
    } catch (err) {
      if (reported) return;
      reported = true;
      error.call(target, `work problems: ${(err as Error).message}`); // the unwrapped one: no recursion
    }
  };

  const flush = (minAge: number): void => {
    const t = now();
    for (const e of entries.values()) if (e.times > e.written && t - e.wroteAt >= minAge) write(e, t);
  };

  const later = (): void => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      flush(gap);
      if ([...entries.values()].some((e) => e.times > e.written)) later();
    }, gap);
    timer.unref?.();
  };

  const record = (raw: string): void => {
    if (busy) return;
    busy = true;
    try {
      const text = clean(raw);
      if (!text) return;
      const t = now();
      if (t - hourStart >= HOUR_MS) {
        flush(0);
        entries.clear();
        hourStart = t;
      }
      const key = keyOf(text);
      let e = entries.get(key);
      if (!e) {
        if (entries.size >= PROBLEM_TEXTS_PER_HOUR) return;
        e = { id: `problem:${where}:${process.pid}:${t.toString(36)}:${++seq}`, at: new Date(t).toISOString(), text, times: 1, written: 0, wroteAt: 0 };
        entries.set(key, e);
        return write(e, t);
      }
      e.times++;
      if (t - e.wroteAt >= gap) write(e, t);
      else later();
    } finally {
      busy = false;
    }
  };

  const safely = (line: () => string): void => {
    try {
      record(line());
    } catch (err) {
      error.call(target, `work problems: a line was not recorded: ${(err as Error).message}`);
    }
  };

  const wrap = (original: (...args: unknown[]) => void) => (...args: unknown[]) => {
    original.apply(target, args);
    safely(() => args.map(argText).join(" "));
  };

  const onExit = () => flush(0);
  target.error = wrap(error);
  target.warn = wrap(warn);
  note = (raw) => safely(() => raw);
  process.on("exit", onExit);

  return () => {
    flush(0);
    if (timer) clearTimeout(timer);
    target.error = error;
    target.warn = warn;
    note = null;
    process.off("exit", onExit);
  };
}

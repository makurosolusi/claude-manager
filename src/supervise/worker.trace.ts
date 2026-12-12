import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { entries } from "../managers/subagent.read.ts";
import { parseTestOutput } from "../verify/verify.testout.ts";
import type { Evidence } from "../verify/verify.types.ts";

// A worker's transcript as normalized events, read incrementally by byte offset (the watchdog tick and the
// SubagentStop check share it). Read-only. The format is Claude Code's own and undocumented: every field is read
// defensively, and an entry that does not fit is skipped.

/** Most bytes one `readTrace` call reads; a longer transcript is read over several calls. */
export const TRACE_READ_MAX_BYTES = 4 * 1024 * 1024;
/** Longest Bash command, tool result and message text kept on an event, in characters. */
export const TRACE_CMD_MAX = 2000;
export const TRACE_RESULT_MAX = 2000;
export const TRACE_TEXT_MAX = 8000;
/** Longest tool input kept on a call event, as JSON characters; a longer input is dropped. */
export const TRACE_INPUT_MAX = 2048;
/** Longest query kept on a call event (Grep/Glob pattern, search query, fetched URL). */
export const TRACE_Q_MAX = 200;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
/** Tools whose input the task mirror reads. */
const INPUT_TOOLS = new Set(["TaskCreate", "TaskUpdate"]);

export type TraceEvent =
  /** The worker's brief (its first user message). */
  | { kind: "brief"; text: string; ts: number | null }
  /** A tool call; `seq` orders calls across reads. `cmd` is the Bash command, `path` the file an edit or read names, `q` the Grep/Glob/Web query, `input` the TaskCreate/TaskUpdate input (≤ TRACE_INPUT_MAX). */
  | { kind: "call"; seq: number; id: string; name: string; cmd?: string; path?: string; q?: string; input?: Record<string, unknown>; edit: boolean; ts: number | null }
  /** A tool result; `exit` is 0 on success, N from "Exit code N" on a failure, null when unknown (interrupted, rejected). */
  | { kind: "result"; id: string; isError: boolean; exit: number | null; text: string; tests?: Evidence["tests"]; ts: number | null }
  | { kind: "text"; text: string; ts: number | null }
  /** Tokens one request spent. A request is written as several entries sharing `id` and usage, so count each id once (`workTokens`). */
  | { kind: "usage"; id: string; work: number; model: string | null; ts: number | null };

export interface TraceRead {
  events: TraceEvent[];
  /** Where the next read starts: just after the last complete line. */
  offset: number;
  /** The next call's `seq`. */
  seq: number;
}

type Json = Record<string, any>; // transcript entries are internal to Claude Code and change between versions
const cut = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);
const textOf = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => String(b.text ?? "")).join("\n") : "");
const stamp = (e: Json): number | null => {
  const t = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
  return Number.isFinite(t) ? t : null;
};
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Work tokens of a request: input + cache creation + output; cache reads are the same context read again, not work. */
export function workOf(usage: Json): number {
  return n(usage.input_tokens) + n(usage.cache_creation_input_tokens) + n(usage.output_tokens);
}

/** Total work tokens in `events`, counting each request once (the most any of its entries reported). */
export function workTokens(events: TraceEvent[]): number {
  const byId = new Map<string, number>();
  for (const e of events) if (e.kind === "usage") byId.set(e.id, Math.max(byId.get(e.id) ?? 0, e.work));
  let sum = 0;
  for (const w of byId.values()) sum += w;
  return sum;
}

function resultEvent(b: Json, ts: number | null): TraceEvent {
  const text = textOf(b.content);
  const isError = b.is_error === true;
  const code = /^Exit code (\d+)/.exec(text)?.[1];
  const tests = parseTestOutput(text);
  return { kind: "result", id: String(b.tool_use_id ?? ""), isError, exit: code !== undefined ? Number(code) : isError ? null : 0, text: cut(text, TRACE_RESULT_MAX), ...(tests ? { tests } : {}), ts };
}

function callEvent(b: Json, seq: number, ts: number | null): TraceEvent {
  const input = (b.input && typeof b.input === "object" ? b.input : {}) as Json;
  const name = String(b.name ?? "tool");
  const path = [input.file_path, input.notebook_path, input.path].find((p) => typeof p === "string" && p);
  const q = [input.pattern, input.query, input.url].find((v) => typeof v === "string" && v);
  const keep = INPUT_TOOLS.has(name) && JSON.stringify(input).length <= TRACE_INPUT_MAX;
  return {
    kind: "call", seq, id: String(b.id), name, edit: EDIT_TOOLS.has(name), ts,
    ...(name === "Bash" && typeof input.command === "string" ? { cmd: cut(input.command, TRACE_CMD_MAX) } : {}),
    ...(path ? { path: String(path) } : {}),
    ...(q ? { q: cut(String(q), TRACE_Q_MAX) } : {}),
    ...(keep ? { input } : {}),
  };
}

/** The events one transcript entry yields, oldest first; `seq` numbers its tool calls. */
function eventsOf(e: Json, seq: number, first: boolean): { out: TraceEvent[]; seq: number } {
  const out: TraceEvent[] = [];
  const ts = stamp(e);
  const content: Json[] = Array.isArray(e.message?.content) ? e.message.content : [];
  if (e.type === "assistant") {
    const u = e.message?.usage;
    const id = String(e.message?.id ?? e.requestId ?? "");
    if (u && typeof u === "object" && id) out.push({ kind: "usage", id, work: workOf(u), model: typeof e.message?.model === "string" ? e.message.model : null, ts });
    for (const b of content) {
      if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) out.push({ kind: "text", text: cut(b.text, TRACE_TEXT_MAX), ts });
      else if (b?.type === "tool_use" && typeof b.id === "string") out.push(callEvent(b, seq++, ts));
    }
  } else if (e.type === "user" && e.isMeta !== true) {
    const results = content.filter((b) => b?.type === "tool_result");
    for (const b of results) out.push(resultEvent(b, ts));
    const text = results.length ? "" : textOf(e.message?.content).trim();
    if (first && text) out.push({ kind: "brief", text: cut(text, TRACE_TEXT_MAX), ts });
  }
  return { out, seq };
}

/** The bytes of `path` from `offset`, at most TRACE_READ_MAX_BYTES; throws with the path when the file cannot be read. */
function readFrom(path: string, offset: number): Buffer {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (err) {
    throw new Error(`read worker transcript ${path}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(Math.max(0, Math.min(TRACE_READ_MAX_BYTES, size - offset)));
    const got = buf.length ? readSync(fd, buf, 0, buf.length, offset) : 0;
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

/**
 * The events in a worker transcript past `offset` (0 for the start), with the offset and `seq` to continue from. Only
 * complete lines are read: a line still being written waits for the next call. A single line longer than
 * TRACE_READ_MAX_BYTES is skipped (its tail fails to parse and is dropped).
 */
export function readTrace(path: string, offset = 0, seq = 0): TraceRead {
  const buf = readFrom(path, offset);
  const lastNl = buf.lastIndexOf(10);
  if (lastNl < 0) return { events: [], offset: buf.length >= TRACE_READ_MAX_BYTES ? offset + buf.length : offset, seq };
  const events: TraceEvent[] = [];
  let first = offset === 0;
  for (const e of entries(buf.subarray(0, lastNl + 1).toString("utf8"), false)) {
    const r = eventsOf(e, seq, first);
    if (e.type === "user" && r.out.some((x) => x.kind === "brief")) first = false;
    events.push(...r.out);
    seq = r.seq;
  }
  return { events, offset: offset + lastNl + 1, seq };
}

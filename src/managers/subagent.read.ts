import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { saidBlocks } from "./said.blocks.ts";

// A worker's own transcript (`<project>/<sessionId>/subagents/agent-<id>.jsonl`, written by Claude Code next to the
// session's transcript): its brief, tool calls with short results, its messages, its final report and its tokens.
// Read-only and bounded: a long run never loads more than SUBAGENT_READ_MAX_BYTES.

/** Most bytes read from the end of a worker transcript; the brief (its first line) is read separately. */
export const SUBAGENT_READ_MAX_BYTES = 4 * 1024 * 1024;
/** Bytes read from the start for the brief, and from the end for the token count. */
export const SUBAGENT_HEAD_BYTES = 256 * 1024;
/** Newest steps kept in a log. */
export const SUBAGENT_STEPS_MAX = 200;
/** Longest tool input summary, tool result and message text, in characters. */
export const SUBAGENT_INPUT_MAX = 300;
export const SUBAGENT_RESULT_MAX = 600;
export const SUBAGENT_TEXT_MAX = 4000;

export type SubagentStep =
  | { kind: "text"; text: string; ts: string | null }
  | { kind: "tool"; id: string; name: string; input: string; result?: string; isError?: boolean; ts: string | null };

export interface SubagentLog {
  prompt: string | null;
  steps: SubagentStep[];
  /** Its last message: the report once it ended, its latest words while it runs. */
  final: string | null;
  tokens: number | null;
  /** True when the read began past the start (older steps dropped). */
  truncated: boolean;
}

type Json = Record<string, any>; // transcript entries are internal to Claude Code and change between versions
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `length` bytes at `start` (fewer at the end of the file). */
export function readRange(path: string, from: "start" | "end", length: number): { text: string; size: number; start: number } {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (err) {
    throw new Error(`read worker transcript ${path}: ${msg(err)}`, { cause: err });
  }
  try {
    const size = fstatSync(fd).size;
    const start = from === "start" ? 0 : Math.max(0, size - length);
    const buf = Buffer.alloc(Math.min(length, size - start));
    const n = readSync(fd, buf, 0, buf.length, start);
    return { text: buf.subarray(0, n).toString("utf8"), size, start };
  } finally {
    closeSync(fd);
  }
}

/** Complete JSON lines of a chunk, an assistant's with what it said (`saidBlocks`); a cut first line (mid-file start) and a line still being written are dropped. */
export function entries(text: string, midFile: boolean): Json[] {
  const lines = text.split("\n");
  if (midFile) lines.shift();
  if (!text.endsWith("\n")) lines.pop();
  return lines.flatMap((l) => {
    if (!l) return [];
    try {
      const e = JSON.parse(l) as Json;
      if (e?.type === "assistant" && Array.isArray(e.message?.content)) e.message.content = saidBlocks(e);
      return [e];
    } catch {
      return []; // a malformed line says nothing about the worker; the rest still reads
    }
  });
}

const blocks = (e: Json): Json[] => (Array.isArray(e.message?.content) ? e.message.content : []);
const textOf = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => String(b.text ?? "")).join("\n") : "");

/** Context size of an assistant entry's request: input + cache read + cache write + output tokens; null without usage. */
export function usageTokens(e: Json): number | null {
  const u = e.message?.usage;
  if (e.type !== "assistant" || !u || typeof u !== "object") return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens) + n(u.output_tokens);
}

/** One line for a tool call's input: the command, path, pattern or task it names, else its JSON. */
export function inputSummary(name: string, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Json;
  const key = ["command", "file_path", "notebook_path", "pattern", "description", "url", "query", "prompt"].find((k) => typeof i[k] === "string" && i[k]);
  return cut(key ? String(i[key]) : JSON.stringify(i), SUBAGENT_INPUT_MAX).replace(/\s+/g, " ");
}

const tokenCache = new Map<string, { size: number; tokens: number | null }>();
/** Paths whose token count is cached; past it the cache starts over (one entry per worker transcript). */
const TOKEN_CACHE_MAX = 500;

/** The tokens of the worker's latest request, from the end of its transcript (re-read only once the file grew); null without a usage yet. */
export function lastTokens(path: string): number | null {
  let size: number;
  try {
    size = statSync(path).size;
  } catch (err) {
    throw new Error(`stat worker transcript ${path}: ${msg(err)}`, { cause: err });
  }
  const hit = tokenCache.get(path);
  if (hit?.size === size) return hit.tokens;
  const { text, start } = readRange(path, "end", SUBAGENT_HEAD_BYTES);
  const list = entries(text, start > 0);
  let tokens: number | null = null;
  for (let k = list.length - 1; k >= 0 && tokens === null; k--) tokens = usageTokens(list[k]!);
  if (tokenCache.size >= TOKEN_CACHE_MAX) tokenCache.clear();
  tokenCache.set(path, { size, tokens });
  return tokens;
}

/** The worker's log, its steps oldest first (the newest SUBAGENT_STEPS_MAX). */
export function readSubagent(path: string): SubagentLog {
  const head = readRange(path, "start", SUBAGENT_HEAD_BYTES);
  const firstUser = entries(head.text, false).find((e) => e.type === "user");
  const prompt = firstUser ? cut(textOf(firstUser.message?.content), SUBAGENT_TEXT_MAX) || null : null;
  const body = head.size <= SUBAGENT_HEAD_BYTES ? head : readRange(path, "end", SUBAGENT_READ_MAX_BYTES);
  const list = entries(body.text, body.start > 0);
  const steps: SubagentStep[] = [];
  const tools = new Map<string, Extract<SubagentStep, { kind: "tool" }>>();
  let tokens: number | null = null;
  let final: string | null = null;
  for (const e of list) {
    const ts = typeof e.timestamp === "string" ? e.timestamp : null;
    if (e.type === "assistant") {
      tokens = usageTokens(e) ?? tokens;
      for (const b of blocks(e)) {
        if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) {
          final = cut(b.text, SUBAGENT_TEXT_MAX);
          steps.push({ kind: "text", text: final, ts });
        } else if (b?.type === "tool_use" && typeof b.id === "string") {
          const step = { kind: "tool" as const, id: b.id, name: String(b.name ?? "tool"), input: inputSummary(String(b.name ?? ""), b.input), ts };
          tools.set(b.id, step);
          steps.push(step);
        }
      }
    } else if (e.type === "user") {
      for (const b of blocks(e)) {
        const step = b?.type === "tool_result" ? tools.get(String(b.tool_use_id)) : undefined;
        if (step) Object.assign(step, { result: cut(textOf(b.content).trim(), SUBAGENT_RESULT_MAX) }, b.is_error === true ? { isError: true } : {});
      }
    }
  }
  return { prompt, steps: steps.slice(-SUBAGENT_STEPS_MAX), final, tokens, truncated: body.start > 0 || steps.length > SUBAGENT_STEPS_MAX };
}

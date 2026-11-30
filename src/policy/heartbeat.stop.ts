import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import { beatDir, beatKey, hasBeat, readBeats, STALE_AFTER_MS, validBeatId, writeBeat, writeBeatFile } from "./heartbeat.ts";
import type { HookInput } from "./policy.types.ts";

// SubagentStop does not fire for a worker ended with TaskStop. PreToolUse sees the call but not whether it worked, so it
// only leaves a marker; the Stop hook (end of the main session's turn) finds the call's tool_result in the transcript
// and writes the worker's `stop` beat when it succeeded. PostToolUse would be sooner, but it is a hook group of its own.

type Env = Record<string, string | undefined>;

const MARK_RE = /^_taskstop-([A-Za-z0-9_-]{1,100})\.json$/;
// ponytail: only the transcript's last 4 MB is read; a turn that writes more after its TaskStop keeps the old behaviour.
const TAIL_BYTES = 4 * 1024 * 1024;
/** A tool call already in flight when the worker was killed may land its beat just after the result. */
const IN_FLIGHT_MS = 2000;

const isMain = (input: HookInput) => input.agent_id === undefined || input.agent_id === null;

/** PreToolUse: marks a main session's TaskStop on a worker that has a beat in this session; anything else is ignored. */
export function noteTaskStop(input: HookInput, env: Env, now = Date.now()): void {
  const id = (input.tool_input as { task_id?: unknown } | null | undefined)?.task_id;
  const key = beatKey(input, env);
  if (!isMain(input) || !key || !validBeatId(id) || !validBeatId(input.tool_use_id) || !hasBeat(key, id)) return;
  writeBeatFile(key, `_taskstop-${input.tool_use_id}.json`, JSON.stringify({ id, ts: now }));
}

function tailLines(path: string): string[] {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    return buf.toString("utf8", 0, readSync(fd, buf, 0, buf.length, start)).split("\n");
  } finally {
    closeSync(fd);
  }
}

/** The outcome of one tool call, or null when its result is not in the transcript (yet: it is written asynchronously). */
function resultOf(lines: string[], use: string): { ok: boolean; ts: number } | null {
  for (const line of lines) {
    if (!line.includes(use)) continue;
    let e: { timestamp?: string; message?: { content?: unknown } } | null;
    try {
      e = JSON.parse(line);
    } catch {
      continue; // cut at the tail's start, or still being written
    }
    const blocks = Array.isArray(e?.message?.content) ? e.message.content : [];
    const hit = blocks.find((b) => b?.type === "tool_result" && b.tool_use_id === use);
    if (hit) return { ok: hit.is_error !== true, ts: Date.parse(e?.timestamp ?? "") };
  }
  return null;
}

/** Stop hook: turns this session's markers into `stop` beats. A failed call, or a worker active again since, gets none. */
export function settleTaskStops(input: HookInput, env: Env, now = Date.now()): void {
  const key = beatKey(input, env);
  if (!isMain(input) || !key || typeof input.transcript_path !== "string") return;
  const dir = beatDir(key);
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error(`list heartbeats ${dir}: ${(err as Error).message}`, { cause: err });
  }
  const marks = files.flatMap((f) => MARK_RE.exec(f)?.[1] ?? []);
  if (!marks.length) return;
  const lines = tailLines(input.transcript_path);
  const beats = readBeats(key);
  for (const use of marks) {
    const path = join(dir, `_taskstop-${use}.json`);
    let mark: { id?: unknown; ts?: unknown } | null = null;
    try {
      mark = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue; // another Stop hook settled it
      if (!(err instanceof SyntaxError)) throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
    }
    const asked = typeof mark?.ts === "number" ? mark.ts : 0;
    const result = resultOf(lines, use);
    if (!result && now - asked < STALE_AFTER_MS) continue; // try again at the next turn end
    const beat = validBeatId(mark?.id) ? beats.get(mark.id) : undefined;
    const at = result && Number.isFinite(result.ts) ? result.ts : asked;
    if (result?.ok && beat && beat.ev !== "stop" && beat.ts <= at + IN_FLIGHT_MS) {
      writeBeat(key, mark!.id as string, { v: 1, ts: Math.max(at, beat.ts), ev: "stop", type: beat.type, ...(beat.cwd ? { cwd: beat.cwd } : {}) });
    }
    rmSync(path, { force: true });
  }
}

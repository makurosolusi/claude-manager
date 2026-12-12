import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { BRAIN_RUN_ENV } from "../claude/claude.oneshot.ts";
import { contextWindow } from "../server/context.window.ts";
import { beatDir, beatKey, writeBeatFile } from "./heartbeat.ts";
import type { HookInput } from "./policy.types.ts";
import { CHECKPOINT_PCT, snapshot } from "./state.checkpoint.ts";

// On a main session's PreToolUse, records its context percentage for the status tools; nobody is told to act on it
// (Claude Code compacts by itself). From CHECKPOINT_PCT on, each refresh also rewrites the deterministic checkpoint. Cheap: one stat per call; the tail is read only after GROWTH_BYTES of growth.

type Env = Record<string, string | undefined>;

/** Growth since the last read before the tail is read again. */
export const GROWTH_BYTES = 256 * 1024;
/** How much of the transcript's end is read to find the newest usage. */
const TAIL_BYTES = 128 * 1024;
const PCT = 100;

interface Marker { size: number; pct?: number }
interface Usage { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number }

/** The context percentage last recorded for a session, or null. */
export function markedPct(key: string): number | null {
  const pct = readMarker(key).pct;
  return typeof pct === "number" ? pct : null;
}

const markerPath = (key: string) => join(beatDir(key), "_context.json");

function readMarker(key: string): Marker {
  let text: string;
  try {
    text = readFileSync(markerPath(key), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { size: 0 };
    throw new Error(`read context marker ${markerPath(key)}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const m = JSON.parse(text) as Partial<Marker> | null;
    if (m && typeof m === "object") return { size: Number(m.size) || 0, ...(typeof m.pct === "number" ? { pct: m.pct } : {}) };
  } catch {
    // falls through: same recovery as a null marker
  }
  return { size: 0 }; // the caller rewrites it at the end of this call
}

/** The last `bytes` of a file as text (the first, likely partial, line is the caller's to drop). */
function tail(path: string, size: number, bytes: number): string {
  const len = Math.min(size, bytes);
  const buf = Buffer.alloc(len);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, len, size - len);
  } finally {
    closeSync(fd);
  }
  return buf.toString("utf8");
}

const lineJson = (line: string): { type?: unknown; isSidechain?: unknown; message?: { model?: unknown; usage?: Usage } } | null => {
  try {
    return JSON.parse(line);
  } catch {
    return null; // the cut first line of the tail, or a line still being written
  }
};

/** Tokens in context and the model from the newest main-thread assistant line, or null when the tail has none. */
export function newestUsage(text: string): { tokens: number; model: string } | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const j = lineJson(lines[i]!);
    const u = j?.message?.usage;
    if (j?.type !== "assistant" || j.isSidechain === true || !u) continue;
    const tokens = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    return { tokens, model: typeof j.message?.model === "string" ? j.message.model : "" };
  }
  return null;
}

/** Records the main session's context percentage (subagents and brain runs: nothing). Throws on I/O errors. */
export function noteContext(input: HookInput & { transcript_path?: unknown }, env: Env): void {
  if ((input.agent_id !== undefined && input.agent_id !== null) || env[BRAIN_RUN_ENV]) return;
  const key = beatKey(input, env);
  const path = input.transcript_path;
  if (!key || typeof path !== "string" || !path) return;
  const size = statSync(path).size;
  const marker = readMarker(key);
  if (size - marker.size <= GROWTH_BYTES && size >= marker.size) return;
  const usage = newestUsage(tail(path, size, TAIL_BYTES));
  const pct = usage ? (usage.tokens / contextWindow(usage.model, usage.tokens)) * PCT : marker.pct; // kept when this call read no usage
  writeBeatFile(key, "_context.json", JSON.stringify({ size, ...(pct === undefined ? {} : { pct: Math.round(pct) }) }), true); // atomic: the mtime always moves (sweep age)
  if (pct !== undefined && pct >= CHECKPOINT_PCT) {
    try {
      snapshot(input, env, pct, "deterministic");
    } catch (err) {
      process.stderr.write(`claude-manager hook: checkpoint not written (${(err as Error).message})\n`); // never costs the context marker
    }
  }
}

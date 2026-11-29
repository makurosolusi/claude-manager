import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { BRAIN_RUN_ENV } from "../claude/claude.oneshot.ts";
import { contextWindow } from "../server/context.window.ts";
import { beatDir, beatKey, writeBeatFile } from "./heartbeat.ts";
import type { HookInput } from "./policy.types.ts";

// Context nudge (v2.1.0): on a main session's PreToolUse, tell the manager once per band (60/75/90 % of its context
// window) to delegate and save state. Cheap by design: one stat per call; the transcript tail is read only after it
// has grown NUDGE_GROWTH_BYTES since the last read.

type Env = Record<string, string | undefined>;

export const NUDGE_BANDS: readonly number[] = [60, 75, 90];
/** Growth since the last read before the tail is read again. */
export const NUDGE_GROWTH_BYTES = 256 * 1024;
/** How much of the transcript's end is read to find the newest usage. */
export const NUDGE_TAIL_BYTES = 128 * 1024;
/** A drop of more than this many points below the last nudged band (a compaction, /clear) re-arms the bands. */
export const NUDGE_RESET_POINTS = 10;
const PCT = 100;
const K = 1000;

interface Marker { size: number; band: number; pct?: number }
interface Usage { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number }

const markerPath = (key: string) => join(beatDir(key), "_context.json");

function readMarker(key: string): Marker {
  let text: string;
  try {
    text = readFileSync(markerPath(key), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { size: 0, band: 0 };
    throw new Error(`read context marker ${markerPath(key)}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const m = JSON.parse(text) as Partial<Marker> | null;
    if (m && typeof m === "object") return { size: Number(m.size) || 0, band: Number(m.band) || 0, ...(typeof m.pct === "number" ? { pct: m.pct } : {}) };
  } catch {
    // falls through: same recovery as a null marker
  }
  process.stderr.write(`context marker ${markerPath(key)} was corrupt; reset\n`);
  return { size: 0, band: 0 }; // the caller rewrites it at the end of this call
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

export const nudgeText = (pct: number, tokens: number, window: number) =>
  `Context is at ~${Math.round(pct)}% (${Math.round(tokens / K)}k of ${Math.round(window / K)}k). Delegate more to workers, write decisions and open tasks to memory now, and consider a fresh session after this step.`;

/** The highest band at or below `pct`, 0 under the first. */
const bandOf = (pct: number) => NUDGE_BANDS.filter((b) => pct >= b).at(-1) ?? 0;

/** The nudge for this call, or "" (subagent, brain run, no transcript, no growth, band already nudged). Throws on I/O errors. */
export function contextNudge(input: HookInput & { transcript_path?: unknown }, env: Env): string {
  if ((input.agent_id !== undefined && input.agent_id !== null) || env[BRAIN_RUN_ENV]) return "";
  const key = beatKey(input, env);
  const path = input.transcript_path;
  if (!key || typeof path !== "string" || !path) return "";
  const size = statSync(path).size;
  const marker = readMarker(key);
  if (size - marker.size <= NUDGE_GROWTH_BYTES && size >= marker.size) return "";
  const usage = newestUsage(tail(path, size, NUDGE_TAIL_BYTES));
  let text = "";
  let band = marker.band;
  let pct = marker.pct; // kept when this call read no usage
  if (usage) {
    const window = contextWindow(usage.model, usage.tokens);
    pct = (usage.tokens / window) * PCT;
    const now = bandOf(pct);
    if (now > band) [band, text] = [now, nudgeText(pct, usage.tokens, window)];
    else if (pct < band - NUDGE_RESET_POINTS) band = now;
  }
  writeBeatFile(key, "_context.json", JSON.stringify({ size, band, ...(pct === undefined ? {} : { pct: Math.round(pct) }) }), true); // atomic: the mtime always moves (sweep age)
  return text;
}

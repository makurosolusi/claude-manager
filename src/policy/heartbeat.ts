import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { agentCli } from "./policy.cli.command.ts";
import type { HookInput } from "./policy.types.ts";

// Worker heartbeats (v2.1.0): the hooks write one small JSON file per worker, `heartbeat/<key>/<agentId>.json`, and the
// host tick and dashboard read them to spot a worker that has gone quiet. Hook fast path: fs only.

type Env = Record<string, string | undefined>;

/** A worker with no beat for this long (past any foreground shell wait) is stalled. */
export const STALL_AFTER_MS = 300_000;
/** A non-stop beat this old means the stop was lost: the worker counts as ended, not stalled. */
export const STALE_AFTER_MS = 6 * 3600_000;
/** Session dirs whose newest file is older than this are swept by `beatSessions`. */
export const BEAT_SWEEP_MS = 24 * 60 * 60 * 1000;
/** Claude Code's default foreground Bash timeout when neither the call nor BASH_DEFAULT_TIMEOUT_MS sets one. */
export const BASH_DEFAULT_WAIT_MS = 120_000;
/** Claude Code's default ceiling for a foreground Bash timeout; a larger call or env value is clamped to it. */
export const BASH_MAX_WAIT_MS = 600_000;
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const EVENTS: readonly string[] = ["start", "tool", "stop"];
const MIN_MS = 60_000;

export interface Beat { v: 1; ts: number; ev: "start" | "tool" | "stop"; type: string; tool?: string; waitMs?: number; cwd?: string }
export type WorkerState = "working" | "waiting-shell" | "stalled" | "done" | "ended";

export const validBeatId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);
/** `<appDir>/heartbeat`, or one session's dir in it; the key is validated so it can never leave that dir. */
export function beatDir(key?: string): string {
  if (key !== undefined && !validBeatId(key)) throw new Error(`invalid heartbeat key "${String(key).slice(0, 100)}"`);
  return key === undefined ? join(appDir(), "heartbeat") : join(appDir(), "heartbeat", key);
}

/** The session a beat belongs to: the host manager's id for a host child, else the hook's session_id; null when invalid. */
export function beatKey(input: HookInput, env: Env): string | null {
  const key = env.CLAUDE_MANAGER_HOST_SESSION || input.session_id;
  return validBeatId(key) ? key : null;
}

/** How long a tool call may legitimately run silent: a foreground Bash's timeout; background shells and Monitor 0. */
export function beatWaitMs(tool: unknown, toolInput: unknown, env: Env): number {
  if (tool !== "Bash") return 0;
  const ti = (toolInput && typeof toolInput === "object" ? toolInput : {}) as { timeout?: unknown; run_in_background?: unknown };
  if (ti.run_in_background === true) return 0;
  const cap = Number(env.BASH_MAX_TIMEOUT_MS) || BASH_MAX_WAIT_MS; // a huge timeout would hide a stall forever
  if (typeof ti.timeout === "number" && ti.timeout > 0) return Math.min(ti.timeout, cap);
  return Math.min(Number(env.BASH_DEFAULT_TIMEOUT_MS) || BASH_DEFAULT_WAIT_MS, cap);
}

const FIELD_MAX = 100;
const CWD_MAX = 200;
const str = (v: unknown, max = FIELD_MAX) => (typeof v === "string" ? v.slice(0, max) : "");

/** The beat for a hook input (tool name and shell wait only on `tool`). */
export function hookBeat(ev: Beat["ev"], input: HookInput, env: Env, now = Date.now()): Beat {
  const cwd = str(input.cwd, CWD_MAX);
  const tool = ev === "tool" ? str(input.tool_name) : "";
  const waitMs = tool ? beatWaitMs(tool, input.tool_input, env) : 0;
  return { v: 1, ts: now, ev, type: str(input.agent_type) || "worker", ...(tool ? { tool } : {}), ...(waitMs ? { waitMs } : {}), ...(cwd ? { cwd } : {}) };
}

/** Writes one worker's beat (dir 0700, file 0600). Throws with the path on failure. */
export function writeBeat(key: string, agentId: string, b: Beat): void {
  if (!validBeatId(agentId)) throw new Error(`invalid heartbeat agent id "${String(agentId).slice(0, 100)}"`);
  writeBeatFile(key, `${agentId}.json`, JSON.stringify(b));
}

/** True when this worker already has a beat file. */
export const hasBeat = (key: string, agentId: string): boolean => validBeatId(agentId) && existsSync(join(beatDir(key), `${agentId}.json`));

/** Writes `name` in a session's heartbeat dir, making the dir (0700) on first use; file 0600; `atomic` = temp file + rename, so the mtime always moves. Throws with the path. */
export function writeBeatFile(key: string, name: string, text: string, atomic = false): void {
  const dir = beatDir(key);
  const path = join(dir, name);
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  const write = atomic ? () => (writeFileSync(tmp, text, { mode: 0o600 }), renameSync(tmp, path)) : () => writeFileSync(path, text, { mode: 0o600 });
  try {
    try {
      write();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      write();
    }
  } catch (err) {
    throw new Error(`write heartbeat ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** A parsed beat, or null for a torn or foreign file. */
function parseBeat(text: string): Beat | null {
  let v: Partial<Beat> | null;
  try {
    v = JSON.parse(text) as Partial<Beat> | null;
  } catch {
    return null; // torn by a concurrent write: the next beat replaces it
  }
  const ok = !!v && v.v === 1 && Number.isFinite(v.ts) && EVENTS.includes(v.ev as string) && typeof v.type === "string";
  return ok ? (v as Beat) : null;
}

const listDir = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`list heartbeats ${dir}: ${(err as Error).message}`, { cause: err });
  }
};
/** Beat files only: `_context.json` is the context nudge's own. */
const beatFiles = (dir: string) => listDir(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_"));

/** Every worker's last beat in one session, by agent id; torn or vanished files are skipped. */
export function readBeats(key: string): Map<string, Beat> {
  const dir = beatDir(key);
  const out = new Map<string, Beat>();
  for (const f of beatFiles(dir)) {
    let text: string;
    try {
      text = readFileSync(join(dir, f), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue; // swept between list and read
      throw new Error(`read heartbeat ${join(dir, f)}: ${(err as Error).message}`, { cause: err });
    }
    const b = parseBeat(text);
    if (b) out.set(f.slice(0, -".json".length), b);
  }
  return out;
}

/** One worker's state from its last beat. */
export function workerHealth(b: Beat, now: number): { state: WorkerState; idleMs: number } {
  const idleMs = Math.max(0, now - b.ts);
  if (b.ev === "stop") return { state: "done", idleMs };
  if (idleMs > STALE_AFTER_MS) return { state: "ended", idleMs };
  const wait = b.waitMs ?? 0;
  if (idleMs > wait + STALL_AFTER_MS) return { state: "stalled", idleMs };
  if (wait > 0 && idleMs <= wait) return { state: "waiting-shell", idleMs };
  return { state: "working", idleMs };
}

/** Beat and marker files (`_context.json` too): a manager that only runs the context nudge is still alive. */
const jsonFiles = (dir: string) => listDir(dir).filter((f) => f.endsWith(".json"));

/**
 * Sessions with a beat in the last `maxAgeMs`, newest first. Read-only unless `sweep`: then every session dir whose
 * newest file (beat or marker, by mtime) is over 24 h old is removed (the host tick does that, never a CLI read).
 */
export function beatSessions(maxAgeMs: number, now = Date.now(), sweep = false): { key: string; cwd?: string; newest: number }[] {
  const root = beatDir();
  const out: { key: string; cwd?: string; newest: number }[] = [];
  for (const key of listDir(root)) {
    if (!validBeatId(key)) continue;
    const dir = join(root, key);
    let newest = 0;
    let newestBeat = "";
    let beatMs = 0;
    try {
      const files = jsonFiles(dir);
      newest = files.length ? 0 : statSync(dir).mtimeMs; // the dir's own mtime only judges a dir with no file
      for (const f of files) {
        const m = statSync(join(dir, f)).mtimeMs;
        newest = Math.max(newest, m);
        if (!f.startsWith("_") && m > beatMs) [beatMs, newestBeat] = [m, f];
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue; // swept or rewritten meanwhile
      throw new Error(`scan heartbeats ${dir}: ${(err as Error).message}`, { cause: err });
    }
    if (now - newest > BEAT_SWEEP_MS) {
      if (sweep) rmSync(dir, { recursive: true, force: true });
      continue;
    }
    if (now - newest > maxAgeMs) continue;
    const cwd = newestBeat ? readBeats(key).get(newestBeat.slice(0, -".json".length))?.cwd : undefined;
    out.push({ key, newest, ...(cwd ? { cwd } : {}) });
  }
  return out.sort((a, b) => b.newest - a.newest);
}

const check = () => `mcp__cm__status / \`${agentCli()} workers status\``;
const who = (w: { agentId: string; type: string; idleMs: number; tool?: string }) =>
  `${w.type || "worker"} (${w.agentId}) has been idle ${Math.floor(w.idleMs / MIN_MS)} min${w.tool ? `, last tool ${w.tool}` : ""}`;

/** The wake-up text for one or more stalled workers. */
export function stallText(ws: { agentId: string; type: string; idleMs: number; tool?: string }[]): string {
  if (ws.length === 1) return `Worker ${who(ws[0]!)}. Check it (${check()}), then TaskStop it and relaunch with a smaller brief.`;
  return `${ws.length} workers went quiet: ${ws.map(who).join("; ")}. Check them (${check()}), then TaskStop each stuck one and relaunch it with a smaller brief.`;
}

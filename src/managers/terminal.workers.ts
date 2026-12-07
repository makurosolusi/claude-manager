import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { WorkerStatus, WorkerView } from "../host/workers.types.ts";
import { readBeats, validBeatId, workerHealth, type Beat, type WorkerState } from "../policy/heartbeat.ts";
import { entries, lastTokens, readRange, readSubagent, SUBAGENT_HEAD_BYTES, SUBAGENT_READ_MAX_BYTES } from "./subagent.read.ts";
import { findTranscript, isSafeSessionId } from "./transcript.read.ts";

// Workers of a Claude Code session the owner runs in his own terminal (not a host child). The hooks key their heartbeats
// by the hook's `session_id` (beatKey), and Claude Code writes each worker's transcript to
// `<projects>/<project>/<session>/subagents/agent-<agentId>.jsonl`. Read-only: nothing here can stop a worker.

const STATUS: Record<WorkerState, WorkerStatus> = { working: "running", "waiting-shell": "running", stalled: "running", done: "completed", ended: "completed" };
const MINUTE_MS = 60_000;

/** One beat as the worker cards, tree and panel read it (no transcript path: the log route finds it again). */
export function beatWorker(agentId: string, b: Beat, now: number): WorkerView {
  const { state, idleMs } = workerHealth(b, now);
  return {
    taskId: agentId, agentId, type: b.type, description: b.type, status: STATUS[state], by: null, startedAt: new Date(b.ts).toISOString(),
    lastTool: b.tool ?? null, unsafe: false, transcriptPath: null, lastActiveAt: b.ts, idleMin: Math.floor(idleMs / MINUTE_MS), stalled: state === "stalled",
    ...(b.ev === "stop" ? { endedAt: new Date(b.ts).toISOString() } : {}),
  };
}

/** Every worker a terminal session's hooks have seen, newest first; none for an invalid id. */
export function terminalWorkers(sessionId: string, now = Date.now()): WorkerView[] {
  if (!validBeatId(sessionId)) return [];
  return [...readBeats(sessionId)].map(([id, b]) => beatWorker(id, b, now)).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

type Json = Record<string, any>; // transcript entries are internal to Claude Code and change between versions
/** One Agent/Task call of the main transcript: the card fields, and the brief only to match a worker by it (never sent). */
interface AgentCall { id: string; type?: string; description?: string; name?: string; prompt?: string }
const AGENT_ID_TEXT = /agentId:\s*([\w-]+)/;
const text = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: Json) => (typeof b?.text === "string" ? b.text : typeof b?.content === "string" ? b.content : text(b?.content))).join("\n") : "");

/**
 * The Agent calls of a main transcript and which worker each started: Claude Code puts the worker's `agentId` in the
 * call's result (`toolUseResult.agentId`, or "agentId: …" in a background launch's receipt).
 */
// ponytail: reads the transcript's last SUBAGENT_READ_MAX_BYTES; calls older than that show without their worker's link
export function agentCalls(mainPath: string): { calls: Map<string, AgentCall>; byAgent: Map<string, string> } {
  const { text: raw, start } = readRange(mainPath, "end", SUBAGENT_READ_MAX_BYTES);
  const calls = new Map<string, AgentCall>();
  const byAgent = new Map<string, string>();
  for (const e of entries(raw, start > 0)) {
    const blocks: Json[] = Array.isArray(e.message?.content) ? e.message.content : [];
    for (const b of blocks) {
      if (b?.type === "tool_use" && (b.name === "Agent" || b.name === "Task") && typeof b.id === "string") {
        const i: Json = b.input && typeof b.input === "object" ? b.input : {};
        calls.set(b.id, { id: b.id, type: i.subagent_type, description: i.description, name: i.name, prompt: typeof i.prompt === "string" ? i.prompt : undefined });
      }
      if (b?.type === "tool_result" && typeof b.tool_use_id === "string" && calls.has(b.tool_use_id)) {
        const agentId = typeof e.toolUseResult?.agentId === "string" ? e.toolUseResult.agentId : AGENT_ID_TEXT.exec(text(b.content))?.[1];
        if (agentId) byAgent.set(agentId, b.tool_use_id);
      }
    }
  }
  return { calls, byAgent };
}

/** The brief of a worker transcript (its first user line), read from the head only. */
function briefOf(path: string): string | null {
  const { text: raw } = readRange(path, "start", SUBAGENT_HEAD_BYTES);
  const first = entries(raw, false).find((e) => e.type === "user");
  return first ? text(first.message?.content) || null : null;
}

const CACHE_MAX = 256;
const reads = new Map<string, { stamp: string; value: unknown }>();
const gone = (err: unknown): boolean => ((err as { code?: string }).code ?? ((err as Error).cause as { code?: string } | undefined)?.code) === "ENOENT";

/**
 * `load()` of a transcript, redone only when its size or mtime changed, so a poll does not re-read files that did not move.
 * A file that is missing (or vanishes between the stat and the read) is "no data": `none`, never an error.
 */
function cached<T>(kind: string, path: string, load: () => T, none: T): T {
  try {
    const st = statSync(path);
    const stamp = `${st.size}:${st.mtimeMs}`;
    const key = `${kind}:${path}`;
    const hit = reads.get(key);
    if (hit?.stamp === stamp) return hit.value as T;
    const value = load();
    if (reads.size >= CACHE_MAX) reads.clear();
    reads.set(key, { stamp, value });
    return value;
  } catch (err) {
    if (gone(err)) return none;
    throw err;
  }
}

/** Workers with their Agent call: id, task and name, so a card sits where the call happened and shows its task. */
export function linkWorkers(workers: readonly WorkerView[], mainPath: string | null, sessionId: string): WorkerView[] {
  if (!mainPath || workers.length === 0) return [...workers];
  const { calls, byAgent } = cached("main", mainPath, () => agentCalls(mainPath), { calls: new Map<string, AgentCall>(), byAgent: new Map<string, string>() });
  const byPrompt = new Map([...calls.values()].flatMap((c) => (c.prompt ? [[c.prompt.trim(), c.id] as const] : [])));
  const taken = new Set(byAgent.values());
  return workers.map((w) => {
    let id = byAgent.get(w.taskId);
    const log = join(dirname(mainPath), sessionId, "subagents", `agent-${w.taskId}.jsonl`);
    // Tokens from its own transcript; a running worker's live step is its newest tool call there (fresher than the beat).
    const run = w.status === "running" ? cached("run", log, () => readSubagent(log), null) : null;
    const step = run?.steps.findLast((s) => s.kind === "tool");
    const tokens = run?.tokens ?? cached("tokens", log, () => lastTokens(log) ?? undefined, undefined);
    const live = { tokens, ...(step?.kind === "tool" ? { lastTool: step.name } : {}) };
    w = { ...w, ...Object.fromEntries(Object.entries(live).filter(([, v]) => v !== undefined)) };
    if (!id) {
      const brief = cached("brief", log, () => briefOf(log), null);
      const hit = brief ? byPrompt.get(brief.trim()) : undefined;
      if (hit && !taken.has(hit)) { id = hit; taken.add(hit); }
    }
    const c = id ? calls.get(id) : undefined;
    return c ? { ...w, toolUseId: c.id, ...(c.type ? { type: c.type } : {}), description: c.description || w.description, ...(c.name ? { name: c.name } : {}) } : w;
  });
}

/** Bot types of the workers still running in a session (the sidebar's "<bots> working"). */
export const runningBots = (sessionId: string, now = Date.now()): string[] =>
  [...new Set(terminalWorkers(sessionId, now).filter((w) => w.status === "running").map((w) => w.type))];

/** The worker's own transcript under the session's `subagents/` dir; null when the session or the file is not found. */
export function terminalWorkerLog(sessionId: string, agentId: string): string | null {
  if (!isSafeSessionId(sessionId) || !validBeatId(agentId)) return null;
  const main = findTranscript(sessionId);
  if (!main) return null;
  const path = join(dirname(main), sessionId, "subagents", `agent-${agentId}.jsonl`);
  return existsSync(path) ? path : null;
}

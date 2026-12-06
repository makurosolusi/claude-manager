import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { WorkerStatus, WorkerView } from "../host/workers.types.ts";
import { readBeats, validBeatId, workerHealth, type Beat, type WorkerState } from "../policy/heartbeat.ts";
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

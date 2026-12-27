import { maskText } from "../claude/secret.mask.ts";
import type { ToolUse } from "./chat.events.ts";
import { REFUSED_STATUSES } from "./connection.failure.ts";
import type { ShellsSaved } from "./workers.shells.ts";
import type { WorkerBrief, WorkerStatus, WorkerView } from "./workers.types.ts";
import { WORKER_PROMPT_MAX_BYTES, capBytes } from "./workers.carry.ts";
import { sizeOf, type Sized } from "./workers.size.ts";

// The host's record of one worker (WorkerRegistry), its report text, and the JSON a host handoff carries to the next host.

/** Longest worker result a view carries, in characters. */
export const WORKER_RESULT_MAX = 500;
/** A worker's report as clients may see it, or null when it says nothing. Masked whole before the cut: half a secret no longer looks like one. */
export function workerResult(text: string): string | null {
  // Claude Code's own trailer (agent id, usage) is not part of the report, and neither is its "launched" receipt.
  const report = text.replace(/(?:^|\n)agentId: [\s\S]*$/, "").trim();
  if (!report || /^Async agent launched|async_launched/.test(report)) return null;
  return maskText(report).text.slice(0, WORKER_RESULT_MAX);
}

export interface Rec {
  toolUseId: string; taskId: string | null; agentId: string | null; type: string; description: string; prompt: string;
  background: boolean; status: WorkerStatus; by: WorkerView["by"]; startedAt: string; lastTool: string | null;
  openBash: ToolUse | null; // latest Bash call of the worker without a result
  activeAt: number; // its launch, or its last task or worker event (ms)
  stopTo: "stopped" | "paused" | null; // what a `stopping` worker becomes once a task event or TaskStop result confirms it
  resumed: boolean; // the host resumed it: a later stop of it is not carried to the next child
  lastNote: string | null; // why the host put it back to `running` (an unconfirmed stop)
  runId: string | null; // a SendMessage revival keeps the task id and starts a new run (spike W-F6)
  callId: string | null; // the real Agent call (a carried worker's `toolUseId` is its task id)
  endedAt: string | null; result: string | null; // both of the latest run
  parent: string | null; // the Agent call of the worker that started it (a nested worker); null for the manager's own calls
  name: string; // the worker's own name from the call input ("wkr-coder-01"), or ""
  resumedAt?: string; // when an ended or paused worker last turned running again
  sized?: Sized | null; // size label, minutes and Own globs read from its brief (absent in records saved before this field)
  outside?: string[]; // files it edited that no Own glob covers
  edits?: Record<string, number>; // files it edited lately, as it named them, with the time (ms)
  noted?: boolean; // the outage note already named it
  refused?: boolean; // its last line was an API failure of the connection (no balance, limit, refused token)
  said?: string; // the newest SendMessage of the manager to it, capped like a brief: names the task a resume is for
}

/** Claude Code's words for a background worker an API failure ended ("Agent "x" failed: API Error: 402 ..."), at the end of a failed task. */
const API_FAILED = /^(?:Agent .*failed: )?API Error: (\d{3})\b/;
/** True when the connection, not the work, ended this worker: its last line said so, or the failed task's summary does. */
export const refusedEnd = (r: Pick<Rec, "refused">, status: WorkerStatus, summary = ""): boolean =>
  !!r.refused || (status === "failed" && REFUSED_STATUSES.has(Number(API_FAILED.exec(summary)?.[1])));

export const idOf = (r: Rec) => r.taskId ?? r.agentId ?? r.toolUseId;
export const fresh = (now: number) => ({ openBash: null, activeAt: now, stopTo: null, resumed: false, lastNote: null, runId: null, callId: null, endedAt: null, result: null, parent: null, name: "" });

/** Target id of a TaskStop input (same keys as the hook guard reads), or "". */
export function stopTarget(input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  return [i.task_id, i.shell_id, i.id].find((id): id is string => typeof id === "string" && !!id) ?? "";
}

/** The record of a carried (resumable) worker: its view and brief from an earlier child. */
export function carriedRec(v: WorkerView, b: WorkerBrief, now: number, noted = false): Rec {
  return {
    ...fresh(now), toolUseId: v.taskId, taskId: v.taskId, agentId: v.agentId && /^[\w-]+$/.test(v.agentId) ? v.agentId : null,
    type: b.type || v.type, description: v.description, prompt: capBytes(b.prompt, WORKER_PROMPT_MAX_BYTES), background: true,
    status: v.status, by: v.by, startedAt: v.startedAt, lastTool: v.lastTool, sized: sizeOf(b.prompt),
    callId: v.toolUseId ?? null, endedAt: v.endedAt ?? null, result: v.result ?? null, ...(noted ? { noted } : {}),
    ...(v.resumedAt ? { resumedAt: v.resumedAt } : {}),
  };
}

/** True when `n` is a relaunch of `old`: the same type and the same description (trimmed, any case) or the same prompt. */
export function supersedes(n: Pick<Rec, "type" | "description" | "prompt">, old: Pick<Rec, "type" | "description" | "prompt">): boolean {
  const d = (s: string) => s.trim().toLowerCase();
  return n.type === old.type && ((!!d(n.description) && d(n.description) === d(old.description)) || (!!n.prompt && n.prompt === old.prompt));
}

/** A child's workers as `WorkerRegistry.save` writes them into `handoff.json`. */
export interface WorkersSaved {
  recs: Rec[];
  /** The manager's TaskStop calls on `stopping` workers: [call id, worker tool_use id]. */
  stopCalls: [string, string][];
  shells: ShellsSaved;
}

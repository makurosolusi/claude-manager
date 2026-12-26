import { useEffect, useState } from "react";
import type { WorkerView } from "../../host/workers.types.ts";
import type { SubagentLog } from "../../managers/subagent.read.ts";
import { getJsonWithToken } from "./workspace.files.ts";
import type { ToolCall } from "./managers.model.ts";
import { botStateOf, type BotState } from "./workspace.team.ts";
import { useKeyEffect } from "./key.effect.use.ts";

// The worker tree of a chat (manager -> its workers -> their nested workers) and one worker's live log. Pure helpers plus
// one hook; the log is fetched again only when the caller's `rev` changes (a worker event or a list refetch), never polled.

const LAUNCHED = /Async agent launched|async_launched/;
const LIVE = new Set<BotState>(["working"]);

/** The workers a call started directly (nested ones name it as their parent), oldest first. */
export const childrenOf = (callId: string, workers: readonly WorkerView[] | null): WorkerView[] =>
  (workers ?? []).filter((w) => w.parentToolUseId === callId).toSorted((a, b) => a.startedAt.localeCompare(b.startedAt));

/** Workers still running anywhere under a call (children, grandchildren…). */
export function runningUnder(callId: string, workers: readonly WorkerView[] | null, seen = new Set<string>()): WorkerView[] {
  if (seen.has(callId)) return [];
  seen.add(callId);
  return childrenOf(callId, workers).flatMap((w) => [...(LIVE.has(botStateOf(w.status)) ? [w] : []), ...(w.toolUseId ? runningUnder(w.toolUseId, workers, seen) : [])]);
}

/** A background launch: its call returned at once with the "async agent launched" receipt, not a report. */
export const isLaunch = (call: Pick<ToolCall, "input" | "preview">): boolean =>
  LAUNCHED.test(call.preview ?? "") || (call.input as { run_in_background?: unknown } | null)?.run_in_background === true;

/**
 * A card's state: the host's worker when it lists one; else a call still open is working, a background launch is working
 * (its call returning means only that it started), an error failed, and any other returned call handed back.
 */
export function cardStateOf(call: ToolCall, worker: WorkerView | undefined): BotState {
  if (worker) return botStateOf(worker.status);
  if (call.status === "error") return "failed";
  return call.status === "running" || isLaunch(call) ? "working" : "done";
}

/** The card a worker shows under: its own call when the manager made it, else its top-level ancestor's (nested workers have no card). */
export function cardOf(toolUseId: string, workers: readonly WorkerView[] | null): string {
  const seen = new Set<string>();
  let id = toolUseId;
  for (let w = (workers ?? []).find((x) => x.toolUseId === id); w?.parentToolUseId && !seen.has(id); w = (workers ?? []).find((x) => x.toolUseId === id)) {
    seen.add(id);
    id = w.parentToolUseId;
  }
  return id;
}

/** A worker's own name, else its task, for a tree row. */
export const workerLabel = (w: Pick<WorkerView, "name" | "description" | "type">): string => w.name || w.description || w.type;

/** The worker the panel shows, by any id the page holds (task id, agent id or call id). */
export const findWorker = (id: string | null, workers: readonly WorkerView[] | null): WorkerView | undefined =>
  id ? (workers ?? []).find((w) => w.taskId === id || w.agentId === id || w.toolUseId === id) : undefined;

/** The log route of a host worker, or with `terminal` of a worker of a session in the owner's terminal (read from its `subagents/` dir). */
export const workerLogPath = (managerId: string, taskId: string, terminal = false) =>
  `/api/managers/${encodeURIComponent(managerId)}/${terminal ? "terminal/" : ""}workers/${encodeURIComponent(taskId)}/log`;

/**
 * Workers of a session from its own files (heartbeats + `subagents/`), for a chat whose workers the host doesn't run
 * (no child: suspended, or resumed in a terminal). Fetched when `sessionId` is set and again on `rev`; [] otherwise.
 */
export function useSessionWorkers(sessionId: string | undefined, rev: string, fetchJson: typeof getJsonWithToken = getJsonWithToken): WorkerView[] {
  const [list, setList] = useState<WorkerView[]>([]);
  useEffect(() => {
    if (!sessionId) return void setList((l) => (l.length ? [] : l));
    let live = true;
    fetchJson<{ workers: WorkerView[] }>(`/api/managers/${encodeURIComponent(sessionId)}/terminal/workers`).then(
      (r) => { if (live) setList(r.workers); },
      (e: unknown) => console.warn(`workers of session ${sessionId}: ${e instanceof Error ? e.message : String(e)}`),
    );
    return () => { live = false; };
  }, [sessionId, rev]);
  return list;
}

/** Host workers first; session-file workers the host doesn't list (by agent id or call id) after them. */
export const mergeWorkers = (host: readonly WorkerView[] | null, files: readonly WorkerView[]): WorkerView[] | null => {
  if (files.length === 0) return host as WorkerView[] | null;
  const known = new Set((host ?? []).flatMap((w) => [w.agentId, w.toolUseId].filter(Boolean)));
  return [...(host ?? []), ...files.filter((w) => !known.has(w.agentId) && !(w.toolUseId && known.has(w.toolUseId)))];
};

export type LogState = { state: "loading" } | { state: "ready"; log: SubagentLog | null } | { state: "error"; message: string };

/** One worker's log, fetched on open and again whenever `rev` changes; a newer fetch supersedes an older one. */
export function useWorkerLog(managerId: string, taskId: string | undefined, rev: string, fetchJson: typeof getJsonWithToken = getJsonWithToken, terminal = false): LogState {
  const [s, setS] = useState<LogState>({ state: "loading" });
  useKeyEffect(() => { setS({ state: "loading" }); }, [managerId, taskId]);
  useEffect(() => {
    if (!taskId) return;
    let live = true;
    fetchJson<{ log: SubagentLog | null }>(workerLogPath(managerId, taskId, terminal)).then(
      (r) => { if (live) setS({ state: "ready", log: r.log }); },
      (e: unknown) => { if (live) setS({ state: "error", message: `worker ${taskId}: ${e instanceof Error ? e.message : String(e)}` }); },
    );
    return () => { live = false; };
  }, [managerId, taskId, rev, terminal]);
  return s;
}

import { useEffect, useMemo, useRef, useState } from "react";
import type { WorkerView } from "../../host/workers.types.ts";
import type { SubagentLog } from "../../managers/subagent.read.ts";
import type { SessionData } from "@/components/manager.session.state.tsx";
import { heldKey, hold, peek } from "./api.store.ts";
import { getJsonWithToken } from "./workspace.files.ts";
import type { ToolCall } from "./managers.model.ts";
import { stripTaskId } from "./task.title.ts";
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
export const workerLabel = (w: Pick<WorkerView, "name" | "description" | "type">): string => w.name || stripTaskId(w.description) || w.type;

/** The worker the panel shows, by any id the page holds (task id, agent id or call id). */
export const findWorker = (id: string | null, workers: readonly WorkerView[] | null): WorkerView | undefined =>
  id ? (workers ?? []).find((w) => w.taskId === id || w.agentId === id || w.toolUseId === id) : undefined;

/** The log route of a host worker, or with `terminal` of a worker of a session in the owner's terminal (read from its `subagents/` dir). */
export const workerLogPath = (managerId: string, taskId: string, terminal = false) =>
  `/api/managers/${encodeURIComponent(managerId)}/${terminal ? "terminal/" : ""}workers/${encodeURIComponent(taskId)}/log`;

/**
 * Workers of a session from its own files (heartbeats + `subagents/`), for a chat whose workers the host doesn't run
 * (no child: suspended, or resumed in a terminal). Fetched when `sessionId` is set and again on `rev`; null until read.
 */
function useSessionWorkers(sessionId: string | undefined, rev: string): WorkerView[] | null {
  const [got, setGot] = useState<{ of: string; list: WorkerView[] } | null>(null);
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    getJsonWithToken<{ workers: WorkerView[] }>(`/api/managers/${encodeURIComponent(sessionId)}/terminal/workers`).then(
      (r) => { if (live) setGot({ of: sessionId, list: r.workers }); },
      (e: unknown) => console.warn(`workers of session ${sessionId}: ${e instanceof Error ? e.message : String(e)}`),
    );
    return () => { live = false; };
  }, [sessionId, rev]);
  return got && got.of === sessionId ? got.list : null;
}

const NO_FILES: WorkerView[] = [];
/** Held for the next visit to the chat only: no rule in view.tab.allow.ts lets it outlive a reload. */
const heldName = (id: string): string => `workers:${id}`;

/**
 * Who works in a chat, as last read: by the host, and without a child of its own (its helpers may run in a terminal that resumed
 * it) by the session's own files (`files`, of session `sid`). Until the first read it is what an earlier visit to the chat read,
 * and null (not known) when there is none, as after a reload, or when that read failed: "nobody works" is only said by a read.
 */
export function useChatWorkers(id: string, { load, manager, view, fresh, problem }: SessionData, rev: string): { workers: WorkerView[] | null; files: WorkerView[]; sid?: string } {
  // A chat that lost its link was read all the same: only the first read counts here. A row held from before says nothing about a child.
  const read = useRef(false);
  read.current ||= fresh;
  const sid = read.current && manager?.pid === null ? manager.sessionId ?? manager.id : undefined;
  const files = useSessionWorkers(sid, rev);
  const known = read.current && (!sid || files !== null);
  const list = useMemo(() => (known ? mergeWorkers(view.workerViews, files ?? NO_FILES) : null), [known, view.workerViews, files]);
  useEffect(() => { if (list) hold(heldName(id), list); }, [id, list]);
  const failed = problem !== null || (load.state !== "ready" && load.state !== "loading");
  const before = known || failed ? null : (peek(heldKey(heldName(id)))?.data as WorkerView[] | undefined);
  return { workers: list ?? before ?? null, files: files ?? NO_FILES, sid };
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

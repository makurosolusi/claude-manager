import { useCallback, useEffect, useRef, useState } from "react";
import type { Severity } from "../../host/health.ts";
import type { HealthItem, ManagersList } from "../../server/managers.types.ts";
import { keepRef } from "./api.client.ts";
import { listManagers } from "./managers.client.ts";
import { LIST_POLL_MS, rememberedManagers } from "./managers.list.shared.ts";
import { withManager } from "./managers.list.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { applyEvent, applySnapshot, emptyChat, type ChatState, type WireEvent } from "./managers.model.ts";
import type { ManagersSocket } from "./managers.socket.ts";

export { LIST_POLL_MS };
const WORKER_TOOLS = ["Agent", "Task"];

/** What a row shows besides the host record: cost of the last turn end and workers still running. */
export interface RowSummary { costUsd: number; workers: number }

export const summaryOf = (c: ChatState): RowSummary => ({
  costUsd: c.costUsd,
  workers: Object.values(c.tools).filter((t) => t.status === "running" && WORKER_TOOLS.includes(t.name)).length,
});

/** What a manager does right now (null = nothing known) and the start of its last message. */
export interface Activity { doing: string | null; last: string | null }
export const LAST_MAX = 200;
/** First non-empty line of a message, cut to fit a card; null for an empty one. */
export function firstLine(text: string | undefined): string | null {
  const line = text?.split("\n").find((l) => l.trim())?.trim();
  return line ? (line.length > LAST_MAX ? `${line.slice(0, LAST_MAX)}…` : line) : null;
}

/** Derived from the chat events alone: the open tool call, else what is streaming, else the running turn. */
export function activityOf(c: ChatState): Activity {
  const tool = Object.values(c.tools).filter((t) => t.status === "running" && !WORKER_TOOLS.includes(t.name)).at(-1);
  const streaming = Object.values(c.streaming);
  const doing = c.turn !== "running" ? null : tool ? `Using ${tool.name}` : streaming.some((s) => s.text) ? "Writing a reply" : streaming.length ? "Thinking" : null;
  return { doing, last: firstLine(c.messages.findLast((m) => m.role === "assistant" && m.text.trim() !== "")?.text) };
}

export interface ManagersLive {
  data: ManagersList | undefined;
  /** `data` was read since this mount; until then it is a list from before, which may be shown but starts nothing. */
  read?: boolean;
  error: Error | undefined;
  loading: boolean;
  /** False once the socket dropped (it reconnects with backoff on its own). */
  connected: boolean;
  summaries: Record<string, RowSummary>;
  activity: Record<string, Activity>;
  /** Worst health warning per manager (absent = healthy): the row shows its message and action. */
  health: Record<string, HealthItem>;
  reload: () => void;
}

const RANK: Severity[] = ["info", "warn", "error"];
/** Worst warning of a list (the first of equal severity), or undefined when it is empty. */
export const worstOf = <T extends { severity: Severity }>(items: readonly T[]): T | undefined =>
  items.reduce<T | undefined>((w, i) => (w === undefined || RANK.indexOf(i.severity) > RANK.indexOf(w.severity) ? i : w), undefined);

/** The managers list kept live: fetch + poll, `status` frames patch rows, one socket subscription per manager feeds cost and workers. */
export function useManagersLive(socket: ManagersSocket): ManagersLive {
  const [data, setData] = useState(rememberedManagers); // the list held from before, until it is read again
  const [read, setRead] = useState(false);
  const [error, setError] = useState<Error>();
  const [connected, setConnected] = useState(true);
  const [summaries, setSummaries] = useState<Record<string, RowSummary>>({});
  const [activity, setActivity] = useState<Record<string, Activity>>({});
  const [health, setHealth] = useState<Record<string, HealthItem>>({});
  const chats = useRef<Record<string, ChatState>>({});

  const reload = useCallback(() => {
    listManagers().then(
      (d) => { setData(d); setRead(true); setError(undefined); },
      (e: unknown) => setError(e instanceof Error ? e : new Error(String(e))),
    );
  }, []);

  useEffect(() => {
    reload();
    const stopPoll = startVisiblePoll(reload, LIST_POLL_MS);
    const touch = (id: string, next: ChatState) => {
      chats.current[id] = next;
      // Most events are text deltas that change neither: keep the old reference so they re-render nothing.
      setSummaries((s) => { const v = keepRef(s[id], summaryOf(next)); return v === s[id] ? s : { ...s, [id]: v }; });
      setActivity((s) => { const v = keepRef(s[id], activityOf(next)); return v === s[id] ? s : { ...s, [id]: v }; });
    };
    const offs = [
      socket.on("status", (f) => {
        setData((d) => (d ? withManager(d, f.manager) : d));
        // The frame carries no `waitingOn`: refetch when the manager now waits, so its reason is not left blank until the next poll.
        if (f.status === "waiting" || f.status === "needs_you") reload();
      }),
      socket.on("snapshot", (f) => touch(f.managerId, applySnapshot(f.events))),
      socket.on("ev", (f) => touch(f.managerId, applyEvent(chats.current[f.managerId] ?? emptyChat(), f.ev as WireEvent))),
      socket.on("health", (f) => setHealth((h) => {
        const { [f.managerId]: _old, ...rest } = h;
        const w = worstOf(f.health);
        return w ? { ...rest, [f.managerId]: w } : rest;
      })),
      socket.on("connection", (f: { up: boolean }) => { setConnected(f.up); if (f.up) reload(); }),
    ];
    return () => { stopPoll(); offs.forEach((off) => off()); };
  }, [socket, reload]);

  const ids = (data?.managers ?? []).map((m) => m.id).join(",");
  useEffect(() => {
    const list = ids ? ids.split(",") : [];
    list.forEach((id) => socket.subscribe(id));
    return () => list.forEach((id) => socket.unsubscribe(id));
  }, [socket, ids]);

  return { data, read, error, loading: !data && !error, connected, summaries, activity, health, reload };
}

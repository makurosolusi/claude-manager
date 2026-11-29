import { useCallback, useEffect, useRef, useState } from "react";
import type { Severity } from "../../host/health.ts";
import type { HealthItem, ManagersList } from "../../server/managers.types.ts";
import { listManagers } from "./managers.client.ts";
import { withManager } from "./managers.list.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { applyEvent, applySnapshot, emptyChat, type ChatState, type WireEvent } from "./managers.model.ts";
import type { ManagersSocket } from "./managers.socket.ts";

/** Fallback refresh of the list (other sessions have no socket frames). */
export const LIST_POLL_MS = 10_000;
const WORKER_TOOLS = ["Agent", "Task"];

/** What a row shows besides the host record: cost of the last turn end and workers still running. */
export interface RowSummary { costUsd: number; workers: number }

export const summaryOf = (c: ChatState): RowSummary => ({
  costUsd: c.costUsd,
  workers: Object.values(c.tools).filter((t) => t.status === "running" && WORKER_TOOLS.includes(t.name)).length,
});

export interface ManagersLive {
  data: ManagersList | undefined;
  error: Error | undefined;
  loading: boolean;
  /** False once the socket dropped (it reconnects with backoff on its own). */
  connected: boolean;
  summaries: Record<string, RowSummary>;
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
  const [data, setData] = useState<ManagersList>();
  const [error, setError] = useState<Error>();
  const [connected, setConnected] = useState(true);
  const [summaries, setSummaries] = useState<Record<string, RowSummary>>({});
  const [health, setHealth] = useState<Record<string, HealthItem>>({});
  const chats = useRef<Record<string, ChatState>>({});

  const reload = useCallback(() => {
    listManagers().then(
      (d) => { setData(d); setError(undefined); },
      (e: unknown) => setError(e instanceof Error ? e : new Error(String(e))),
    );
  }, []);

  useEffect(() => {
    reload();
    const stopPoll = startVisiblePoll(reload, LIST_POLL_MS);
    const touch = (id: string, next: ChatState) => {
      chats.current[id] = next;
      setSummaries((s) => ({ ...s, [id]: summaryOf(next) }));
    };
    const offs = [
      socket.on("status", (f) => setData((d) => (d ? withManager(d, f.manager) : d))),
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

  return { data, error, loading: !data && !error, connected, summaries, health, reload };
}

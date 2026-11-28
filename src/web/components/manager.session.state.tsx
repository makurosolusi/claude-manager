import { useEffect, useState } from "react";
import type { Approval } from "../../host/approvals.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { ManagerDetail, HealthItem } from "../../server/managers.types.ts";
import { emptyView, isWire, mergeSnapshot, reduceView, resolveApproval, upsertApproval, type ChatView } from "@/components/manager.session.model.tsx";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";

/** What the page shows before (or instead of) the chat. `outside` = not host-owned: the transcript, read-only. */
export type Load =
  | { state: "loading" }
  | { state: "ready" }
  | { state: "not-found" }
  | { state: "outside" }
  | { state: "host-down"; cause: string }
  | { state: "error"; message: string };

/** GET /api/managers/:id; a 503 that asks for "Start host" is flagged like the shared client does. */
async function getDetail(id: string): Promise<ManagerDetail> {
  const path = `/api/managers/${encodeURIComponent(id)}`;
  let res: Response;
  try {
    res = await fetch(path, { cache: "no-store" });
  } catch (err) {
    throw new Error(`GET ${path} failed: network error (${(err as Error).message})`, { cause: err });
  }
  if (res.ok) return (await res.json()) as ManagerDetail;
  const body = (await res.json().catch(() => null)) as { error?: string; action?: string } | null;
  throw new ManagersApiError("GET", path, res.status, body?.error ?? res.statusText, res.status === 503 && body?.action === "start-host");
}

async function hasTranscript(id: string): Promise<boolean> {
  const res = await fetch(`/api/managers/${encodeURIComponent(id)}/transcript?limit=1`, { cache: "no-store" });
  return res.ok;
}

async function classify(id: string, err: unknown): Promise<Load> {
  if (err instanceof ManagersApiError && err.startHost) return { state: "host-down", cause: err.serverMessage };
  if (err instanceof ManagersApiError && err.status === 404) return (await hasTranscript(id).catch(() => false)) ? { state: "outside" } : { state: "not-found" };
  return { state: "error", message: (err as Error).message };
}

export interface SessionData {
  load: Load;
  manager: ManagerRecord | null;
  health: HealthItem[];
  approvals: Approval[];
  view: ChatView;
  /** True after the socket dropped, until it is back. */
  reconnecting: boolean;
  reload: () => void;
}

type Frame = { managerId?: string } & Record<string, any>;

/** One manager's live state: the status view over REST, then snapshot + events, status, health and approvals over the shared socket. */
export function useManagerSession(id: string): SessionData {
  const socket = useManagersSocket();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [manager, setManager] = useState<ManagerRecord | null>(null);
  const [health, setHealth] = useState<HealthItem[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [view, setView] = useState<ChatView>(emptyView);
  const [reconnecting, setReconnecting] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    getDetail(id).then(
      (d) => {
        if (!alive) return;
        setManager(d.manager);
        setHealth(d.health);
        setApprovals((list) => (d.approvals as Approval[]).reduce(upsertApproval, list));
        setView((v) => mergeSnapshot(v, d.events));
        setLoad({ state: "ready" });
      },
      async (err: unknown) => {
        const next = await classify(id, err);
        if (alive) setLoad(next);
      },
    );
    return () => { alive = false; };
  }, [id, tick]);

  useEffect(() => {
    const mine = (f: Frame) => f.managerId === id;
    const offs = [
      socket.on("snapshot", (f: Frame) => mine(f) && setView((v) => mergeSnapshot(v, f.events))),
      socket.on("ev", (f: Frame) => mine(f) && isWire(f.ev) && setView((v) => reduceView(v, f.ev))),
      socket.on("status", (f: Frame) => mine(f) && setManager(f.manager)),
      socket.on("health", (f: Frame) => mine(f) && setHealth(f.health)),
      socket.on("approval", (f: Frame) => mine(f) && setApprovals((a) => upsertApproval(a, f.approval))),
      socket.on("resolved", (f: Frame) => mine(f) && f.kind !== "policy" && setApprovals((a) => resolveApproval(a, f as never, new Date().toISOString()))),
      socket.on("connection", (f: { up: boolean }) => setReconnecting(!f.up)),
    ];
    socket.subscribe(id);
    return () => {
      offs.forEach((off) => off());
      socket.unsubscribe(id);
    };
  }, [socket, id]);

  return { load, manager, health, approvals, view, reconnecting, reload: () => { setLoad({ state: "loading" }); setTick((n) => n + 1); } };
}

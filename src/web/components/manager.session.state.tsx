import { useCallback, useEffect, useRef, useState } from "react";
import type { Approval } from "../../host/approvals.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { createWorkerSync } from "@/components/manager.session.worker.sync.ts";
import type { HealthItem } from "../../server/managers.types.ts";
import { emptyView, isWire, mergeSnapshot, reduceView, resolveApproval, setWorkerViews, touchesWorkers, upsertApproval, withStatus, withWorkerViews, type ChatView } from "@/components/manager.session.model.tsx";
import { fetchTranscript, getManager, ManagersApiError } from "@/lib/managers.client.ts";
import { createBatch } from "@/lib/draw.batch.ts";
import type { WireEvent } from "@/lib/managers.model.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";

/** What the page shows before (or instead of) the chat. `outside` = not host-owned: the transcript, read-only. */
export type Load =
  | { state: "loading" }
  | { state: "ready" }
  | { state: "not-found" }
  | { state: "outside" }
  | { state: "host-down"; cause: string; stoppedByOwner?: boolean }
  | { state: "error"; message: string };

async function classify(id: string, err: unknown): Promise<Load> {
  if (err instanceof ManagersApiError && err.startHost) return { state: "host-down", cause: err.serverMessage, stoppedByOwner: err.stoppedByOwner };
  if (err instanceof ManagersApiError && err.status === 404) return (await fetchTranscript(id, null, 1).then(() => true, () => false)) ? { state: "outside" } : { state: "not-found" };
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
  /** Replaces the worker list in `view`. */
  setWorkers: (list: WorkerView[]) => void;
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
  // Pieces of a streamed answer come many to a frame and are drawn once; everything else is applied as it comes, after the held pieces.
  const [events] = useState(() => createBatch<WireEvent>((evs) => setView((v) => evs.reduce(reduceView, v))));

  useEffect(() => {
    let alive = true;
    getManager(id).then(
      (d) => {
        if (!alive) return;
        events.flush();
        setManager(d.manager);
        setHealth(d.health);
        setApprovals((list) => (d.approvals as Approval[]).reduce(upsertApproval, list));
        setView((v) => withWorkerViews(mergeSnapshot(v, d.events), d));
        setLoad({ state: "ready" });
      },
      async (err: unknown) => {
        const next = await classify(id, err);
        if (alive) setLoad(next);
      },
    );
    return () => { alive = false; };
  }, [id, tick]);

  const setWorkers = useCallback((list: WorkerView[]) => setView((v) => setWorkerViews(v, list)), []);
  // The ev handler is bound once per id; it reads the newest tools and connection state through refs.
  const tools = useRef(view.chat.tools);
  tools.current = view.chat.tools;
  const down = useRef(reconnecting);
  down.current = reconnecting;

  useEffect(() => {
    const mine = (f: Frame) => f.managerId === id;
    // Status frames carry no workers, so the page pulls them over REST when an event says they may have changed.
    const sync = createWorkerSync(id, setWorkers);
    const onEv = (f: Frame) => {
      if (!mine(f) || !isWire(f.ev)) return;
      const ev = f.ev;
      if (ev.type === "delta") return events.hold(ev);
      events.flush(ev);
      if (!down.current && touchesWorkers(ev, tools.current)) sync.poke();
    };
    let alive = true;
    let joined = false;
    const onSnapshot = (f: Frame) => {
      if (!mine(f)) return;
      events.flush();
      setView((v) => withWorkerViews(mergeSnapshot(v, f.events), f));
      // A later one means the link to the host was lost: the status frames of that time never came (a host that stopped in the
      // middle of a turn), and a snapshot carries no helpers.
      if (joined) {
        getManager(id).then(
          (d) => { if (alive) { events.flush(); setManager(d.manager); setHealth(d.health); setView((v) => withWorkerViews(withStatus(v, d.manager), d)); } },
          (err: unknown) => console.warn(`chat ${id}: reading it again after a lost link failed: ${(err as Error).message}`),
        );
      }
      joined = true;
    };
    const offs = [
      () => { alive = false; events.flush(); sync.cancel(); },
      socket.on("snapshot", onSnapshot),
      socket.on("ev", onEv),
      socket.on("status", (f: Frame) => { if (mine(f)) { events.flush(); setManager(f.manager); setView((v) => withStatus(v, f.manager)); } }),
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
  }, [socket, id, setWorkers, events]);

  return { load, manager, health, approvals, view, reconnecting, setWorkers, reload: () => { setLoad({ state: "loading" }); setTick((n) => n + 1); } };
}

import { useCallback, useEffect, useRef, useState } from "react";
import type { Approval } from "../../host/approvals.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { heldStart } from "@/components/manager.session.held.ts";
import { createWorkerSync } from "@/components/manager.session.worker.sync.ts";
import type { HealthItem } from "../../server/managers.types.ts";
import { emptyView, GONE_BY,isWire, mergeSnapshot, rebase, reduceView, resolveApproval, setWorkerViews, takeSnapshot, touchesWorkers, upsertApproval, withStatus, withWorkerViews, type ChatView, type Gap } from "@/components/manager.session.model.tsx";
import { fetchTranscript, getManager, ManagersApiError } from "@/lib/managers.client.ts";
import { createBatch } from "@/lib/draw.batch.ts";
import type { WireEvent } from "@/lib/managers.model.ts";
import { onWake } from "@/lib/managers.socket.ts";
import { isPassing, useRetry } from "@/lib/read.retry.ts";
import { refreshInbox, useManagersSocket } from "@/lib/use.managers.ts";

/** What the page shows before (or instead of) the chat. `outside` = not host-owned: the transcript, read-only. */
export type Load =
  | { state: "loading" }
  | { state: "ready" }
  | { state: "not-found" }
  | { state: "outside" }
  | { state: "host-down"; cause: string; stoppedByOwner?: boolean }
  /** `passing`: the server is away for a moment, and the chat is read again by itself. */
  | { state: "error"; message: string; passing: boolean };

async function classify(id: string, err: unknown): Promise<Load> {
  if (err instanceof ManagersApiError && err.startHost) return { state: "host-down", cause: err.serverMessage, stoppedByOwner: err.stoppedByOwner };
  if (err instanceof ManagersApiError && err.status === 404) return (await fetchTranscript(id, null, 1).then(() => true, () => false)) ? { state: "outside" } : { state: "not-found" };
  return { state: "error", message: (err as Error).message, passing: isPassing(err) };
}

export interface SessionData {
  load: Load;
  manager: ManagerRecord | null;
  health: HealthItem[];
  approvals: Approval[];
  view: ChatView;
  /** True after the socket dropped, until it is back. */
  reconnecting: boolean;
  /** False until the chat was read since it was last shown or linked: nothing running and no open approval may be answered then. */
  fresh: boolean;
  /** Why the last read of a chat already on the page failed (its rows stay). */
  problem: Load | null;
  /** Replaces the worker list in `view`. */
  setWorkers: (list: WorkerView[]) => void;
  /** Drops the rows a gap left stale, once the transcript read covers them. */
  rebase: (gap: Gap) => void;
  reload: () => void;
}

/** The host's open cards replace ours. One it no longer lists was answered or ran out meanwhile: it stays, as answered. */
const replaceApprovals = (held: Approval[], open: Approval[]): Approval[] => [
  ...held.filter((a) => !open.some((o) => o.id === a.id)).map((a): Approval => (a.status === "pending" ? { ...a, status: "denied", by: GONE_BY } : a)),
  ...open,
];

type Frame = { managerId?: string } & Record<string, any>;

/** One manager's live state: the status view over REST, then snapshot + events, status, health and approvals over the shared socket. */
export function useManagerSession(id: string): SessionData {
  const socket = useManagersSocket();
  // The rows held from before are drawn until the chat was read; what they stand for now is not known (`fresh` stays false).
  const [start] = useState(() => heldStart(id));
  const [load, setLoad] = useState<Load>({ state: start ? "ready" : "loading" });
  const [manager, setManager] = useState<ManagerRecord | null>(start?.manager ?? null);
  const [health, setHealth] = useState<HealthItem[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [view, setView] = useState<ChatView>(() => start?.view ?? emptyView());
  const [reconnecting, setReconnecting] = useState(false);
  const [tick, setTick] = useState(0);
  // Pieces of a streamed answer come many to a frame and are drawn once; everything else is applied as it comes, after the held pieces.
  const [events] = useState(() => createBatch<WireEvent>((evs) => setView((v) => evs.reduce(reduceView, v))));

  const [fresh, setFresh] = useState(false);
  const [problem, setProblem] = useState<Load | null>(null);
  const held = useRef(false);
  held.current ||= manager !== null;
  /** The chat was read on this page, not only drawn from what was held. */
  const wasRead = useRef(false);
  /** The page was away (hidden, or the link down): what comes next may not join up with what it holds. */
  const away = useRef(false);
  /** The last read of a chat on the page failed: the next snapshot tries again. */
  const failed = useRef(false);
  /** The number of the newest read, and the approval frames that came while it was out (its answer is older than they are). */
  const reading = useRef<{ n: number; since: ((list: Approval[]) => Approval[])[] }>({ n: 0, since: [] });
  const retry = useRetry(() => read());
  const read = useCallback(() => {
    retry.busy();
    const n = ++reading.current.n;
    reading.current.since = [];
    getManager(id).then(
      (d) => {
        if (n !== reading.current.n) return;
        events.flush();
        wasRead.current = true;
        const since = reading.current.since;
        const check = away.current;
        // An idle chat whose host remembers nothing of a turn (a restart) has no turn open, whatever was last seen.
        const status = d.events.length === 0 && d.manager.status === "waiting" ? { pid: null } : d.manager;
        setManager(d.manager);
        setHealth(d.health);
        setApprovals((held) => since.reduce((list, change) => change(list), replaceApprovals(held, d.approvals as Approval[])));
        setView((v) => withWorkerViews(withStatus((check ? takeSnapshot : mergeSnapshot)(v, d.events), status), d));
        setLoad({ state: "ready" });
        retry.done();
        failed.current = false;
        setProblem(null);
        setFresh(true);
      },
      async (err: unknown) => {
        const next = await classify(id, err);
        if (n !== reading.current.n) return;
        // A failed read never takes away a chat already on the page; only an answer that it is gone does.
        if (held.current && (next.state === "host-down" || next.state === "error")) {
          failed.current = true;
          setFresh(false);
          setProblem(next);
          retry.failed(true); // the rows on the page are old until a read works, whatever the reason
        } else {
          setLoad(next);
          retry.failed(isPassing(err));
        }
      },
    );
  }, [id, events, retry]);

  useEffect(() => {
    read();
    return () => {
      retry.done();
      reading.current.n++;
      away.current = true;
      setFresh(false);
    };
  }, [read, tick, retry]);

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
    let joined = false;
    const onSnapshot = (f: Frame) => {
      if (!mine(f)) return;
      events.flush();
      const check = joined || away.current;
      setView((v) => withWorkerViews((check ? takeSnapshot : mergeSnapshot)(v, f.events), f));
      // A later one means the link to the host was lost: the status frames of that time never came (a host that stopped in the
      // middle of a turn), and a snapshot carries no helpers.
      if (joined || failed.current) {
        setFresh(false);
        read();
      }
      joined = true;
    };
    /** Nothing held counts as current any more, and a read still out is not waited for: the next snapshot reads again. */
    const lost = () => {
      away.current = true;
      // A first read still out is kept: nothing else would ask for the chat again.
      if (!wasRead.current) return;
      joined = true;
      retry.done();
      reading.current.n++;
      setFresh(false);
    };
    // Shown again: the link may have dropped, or come back, while nothing here was listening.
    if (held.current) {
      setReconnecting(socket.dropped);
      if (socket.dropped) lost();
    }
    const approval = (change: (list: Approval[]) => Approval[]) => {
      reading.current.since.push(change);
      setApprovals(change);
    };
    const offs = [
      () => { events.flush(); sync.cancel(); },
      socket.on("snapshot", onSnapshot),
      socket.on("ev", onEv),
      socket.on("status", (f: Frame) => { if (mine(f)) { events.flush(); setManager(f.manager); setView((v) => withStatus(v, f.manager)); } }),
      socket.on("health", (f: Frame) => mine(f) && setHealth(f.health)),
      socket.on("approval", (f: Frame) => mine(f) && approval((a) => upsertApproval(a, f.approval))),
      socket.on("resolved", (f: Frame) => mine(f) && f.kind !== "policy" && approval((a) => resolveApproval(a, f as never, new Date().toISOString()))),
      socket.on("connection", (f: { up: boolean }) => {
        setReconnecting(!f.up);
        if (!f.up) lost();
      }),
    ];
    socket.subscribe(id);
    return () => {
      offs.forEach((off) => off());
      socket.unsubscribe(id);
    };
  }, [socket, id, setWorkers, events, read, retry]);

  // After a sleep or a lost network the link can look alive and be dead: the chat is read once more, over what is on the page.
  useEffect(() => onWake(() => {
    // With the link known to be down, the snapshot that comes with it reads the chat.
    if (!held.current || socket.dropped) return;
    away.current = true;
    setFresh(false);
    refreshInbox();
    read();
  }), [socket, read]);

  const rebaseView = useCallback((gap: Gap) => setView((v) => rebase(v, gap)), []);
  const reload = () => {
    if (!held.current) setLoad({ state: "loading" });
    setProblem(null);
    setTick((n) => n + 1);
  };
  return { load, manager, health, approvals, view, reconnecting, fresh, problem, setWorkers, rebase: rebaseView, reload };
}

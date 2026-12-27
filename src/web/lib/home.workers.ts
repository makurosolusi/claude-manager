import { createContext, useContext, useEffect, useState } from "react";
import type { WorkerView } from "../../host/workers.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { refreshWorkers } from "@/components/manager.session.worker.sync.ts";
import { notChecked } from "@/components/workspace.team.tsx";
import { heldKey, peek } from "./api.store.ts";
import { useHeld } from "./held.use.ts";
import type { UnifiedRow } from "./managers.unified.ts";
import { fetchTranscript } from "./managers.client.ts";
import { firstLine } from "./managers.live.ts";
import type { ManagersSocket } from "./managers.socket.ts";
import { startVisiblePoll } from "./poll.visible.ts";

/** Shortest time between two worker fetches of one manager. */
export const WORKER_MIN_GAP_MS = 2_000;
/** A terminal manager sends no chat events, so its card is polled. */
export const TERMINAL_POLL_MS = 10_000;
const TRANSCRIPT_TAIL = 20;
/** Events after which a manager's workers may have changed. */
const WORKER_EVENTS = ["task", "worker", "tool_result", "turn_end"];

export interface HomeDetail { workers?: WorkerView[]; /** What an earlier visit saw, while this one has not read them. */ before?: WorkerView[]; last?: string | null }

/** What this visit has not read yet: the whole list (`stale`), managers by id whose helpers ran on an earlier visit (`unread`), and whether any manager may have helpers nobody read (`helpersOpen`). */
export const HomeSeen = createContext<{ stale: boolean; unread: ReadonlySet<string>; helpersOpen?: boolean }>({ stale: false, unread: new Set() });

/** How to draw a row now: until this visit's read a running row says "Not checked yet" for its status and its helpers. */
export function useSeen<R extends UnifiedRow | null>(row: R) {
  const { stale, unread } = useContext(HomeSeen);
  const unchecked = stale && !!row?.running;
  const r = unchecked ? { ...row, status: { key: "sleeping" as const, label: notChecked(), tone: "neutral" as const } } : row;
  const ranBefore = !!row?.m && row.running && unread.has(row.m.id);
  return { r, stale, unchecked, helpersUnchecked: unchecked ? ranBefore || !!row?.workers : ranBefore && row?.workers !== 0 };
}

/** Kept in memory over a page change, never over a reload. */
const HELD_WORKERS = "page:home.workers";
type HeldWorkers = Record<string, WorkerView[]>;

/** Runs `fn` at most once per `ms`: the first poke at once, later ones when the gap is over. */
export function createThrottle(fn: () => void, ms = WORKER_MIN_GAP_MS) {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => { timer = null; last = Date.now(); fn(); };
  return {
    poke: () => { if (timer === null) timer = setTimeout(run, Math.max(0, last + ms - Date.now())); },
    cancel: () => { if (timer !== null) clearTimeout(timer); timer = null; },
  };
}

/** Terminal managers whose last message is polled: none with `workersOnly` (the Managers page shows no messages). */
export const polledTerminals = (rows: readonly (readonly [id: string, mode: string])[], workersOnly = false): string[] =>
  workersOnly ? [] : rows.filter(([, mode]) => mode === "terminal").map(([id]) => id);

/** Workers of each manager, refetched on its events; for a terminal manager also its last message, every 10 s (unless `workersOnly`). */
export function useHomeDetail(socket: ManagersSocket, managers: readonly ManagerRow[], opts: { workersOnly?: boolean } = {}): Record<string, HomeDetail> {
  const [detail, setDetail] = useState<Record<string, HomeDetail>>({});
  const { data: before, hold } = useHeld<HeldWorkers>(HELD_WORKERS, managers.length > 0);
  const key = managers.map((m) => `${m.id}:${m.mode}`).join(",");
  useEffect(() => {
    let live = true;
    const put = (id: string, patch: HomeDetail) => { if (live) setDetail((d) => ({ ...d, [id]: { ...d[id], ...patch } })); };
    const rows = key ? key.split(",").map((k) => k.split(":") as [string, string]) : [];
    const pokes = new Map(rows.map(([id]) => [id, createThrottle(() => void refreshWorkers(id, (workers) => {
      put(id, { workers });
      hold({ ...(peek(heldKey(HELD_WORKERS))?.data as HeldWorkers | undefined), [id]: workers });
    }))]));
    const poke = (f: { managerId: string }) => pokes.get(f.managerId)?.poke();
    pokes.forEach((p) => p.poke());
    const offs = [
      socket.on("snapshot", poke),
      socket.on("ev", (f: { managerId: string; ev: { type?: string } }) => { if (WORKER_EVENTS.includes(f.ev?.type ?? "")) poke(f); }),
    ];
    const terminals = polledTerminals(rows, opts.workersOnly);
    const loadTerminals = () => Promise.all(terminals.map(async (id) => {
      pokes.get(id)!.poke();
      try {
        const page = await fetchTranscript(id, null, TRANSCRIPT_TAIL);
        put(id, { last: firstLine(page.items.findLast((m) => m.role === "assistant" && m.text.trim() !== "")?.text) });
      } catch (e) {
        console.warn(`last message of ${id} unavailable: ${(e as Error).message}`); // the card keeps the previous one
      }
    }));
    const stop = terminals.length ? (void loadTerminals(), startVisiblePoll(loadTerminals, TERMINAL_POLL_MS)) : () => {};
    return () => { live = false; stop(); offs.forEach((off) => off()); pokes.forEach((p) => p.cancel()); };
  }, [socket, key, opts.workersOnly, hold]);
  return Object.fromEntries(managers.map((m) => [m.id, detail[m.id]?.workers ? detail[m.id]! : { ...detail[m.id], before: before?.[m.id] }]));
}

import { useCallback, useEffect, useState } from "react";
import type { BrainHistoryLine, BrainView } from "../../brain/brain.types.ts";
import { brainApi, type BrainApi } from "@/lib/brain.client.ts";

export type BrainLoad =
  | { state: "loading" }
  | { state: "ready"; view: BrainView; history: BrainHistoryLine[] }
  | { state: "none" }
  | { state: "host-down"; message: string; stoppedByOwner: boolean }
  | { state: "error"; message: string };

const HISTORY_LIMIT = 30;

/**
 * Turns a failed load into a page state: 404 = not a brain key (a project with no brain yet loads as an empty view),
 * 503 start-host = host down (writes need it, reads do not).
 */
export function classifyLoad(err: unknown): BrainLoad {
  const e = err as { status?: number; startHost?: boolean; serverMessage?: string; stoppedByOwner?: boolean; message: string };
  if (e.status === 404) return { state: "none" };
  if (e.startHost) return { state: "host-down", message: e.serverMessage ?? e.message, stoppedByOwner: e.stoppedByOwner === true };
  return { state: "error", message: e.message };
}

/**
 * One brain plus its history; `reload` refetches both and `set` swaps in a view a save returned. A null `key` loads nothing.
 * `refresh` is a counter the caller bumps (the session rail bumps it on each "Brain updated" row) to refetch.
 */
export function useBrain(key: string | null, api: BrainApi = brainApi, refresh = 0) {
  const [load, setLoad] = useState<BrainLoad>({ state: "loading" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (key === null) return;
    let alive = true;
    Promise.all([api.get(key), api.history(key, HISTORY_LIMIT)]).then(
      ([view, h]) => alive && setLoad({ state: "ready", view, history: h.items }),
      (err: unknown) => alive && setLoad(classifyLoad(err)),
    );
    return () => { alive = false; };
  }, [key, tick, api, refresh]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  /** Swaps in the view a save answered with, before the history refetch lands. */
  const set = useCallback((view: BrainView) => setLoad((l) => (l.state === "ready" ? { ...l, view } : l)), []);
  return { load, reload, set };
}

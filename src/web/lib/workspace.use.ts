import { useCallback, useEffect, useState } from "react";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { listManagers } from "./managers.client.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { listRoots, type WorkspaceRoot } from "./workspace.client.ts";

/** Recents refresh interval while the tab is visible, in ms. */
export const RECENTS_POLL_MS = 10_000;
/** Width from which the rail sits beside the chat (below it, a drawer). */
export const WIDE_QUERY = "(min-width: 1024px)";

/** Known project folders: `undefined` while loading, `Error` when the call failed. */
export function useRoots(): { roots: WorkspaceRoot[] | undefined; error: Error | undefined; reload: () => void } {
  const [roots, setRoots] = useState<WorkspaceRoot[]>();
  const [error, setError] = useState<Error>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    listRoots().then((r) => { if (alive) { setRoots(r); setError(undefined); } }, (e: unknown) => { if (alive) setError(e instanceof Error ? e : new Error(String(e))); });
    return () => { alive = false; };
  }, [tick]);
  return { roots, error, reload: useCallback(() => { setError(undefined); setTick((n) => n + 1); }, []) };
}

const within = (cwd: string | null | undefined, root: string | undefined) => !root || (!!cwd && (cwd === root || cwd.startsWith(`${root}/`)));

export interface Recents { live: ManagerRow[]; past: OutsideSession[]; loaded: boolean }

/** Live chats and past sessions of one project, newest first; refreshed by a visibility-gated poll and `reload`. */
export function useRecents(root: string | undefined): Recents & { reload: () => void } {
  const [data, setData] = useState<Recents>({ live: [], past: [], loaded: false });
  const load = useCallback(() => listManagers().then(
    (r) => setData({ live: r.managers.filter((m) => within(m.cwd, root)), past: r.others.filter((o) => within(o.cwd, root)), loaded: true }),
    (e: unknown) => { console.warn(`recents unavailable: ${(e as Error).message}`); setData((d) => ({ ...d, loaded: true })); },
  ), [root]);
  useEffect(() => {
    void load();
    return startVisiblePoll(load, RECENTS_POLL_MS);
  }, [load]);
  return { ...data, reload: () => void load() };
}

/** True from 1024 px wide. */
export function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof matchMedia === "function" && matchMedia(WIDE_QUERY).matches);
  useEffect(() => {
    const mq = matchMedia(WIDE_QUERY);
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return wide;
}

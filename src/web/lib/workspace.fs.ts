import { useEffect, useRef } from "react";
import type { ManagersSocket } from "./managers.socket.ts";
import { useManagersSocket } from "./use.managers.ts";

/** What the server pushes when files under a watched project change: relative paths, or `overflow` when there were too many to list. */
export interface FsFrame { root: string; paths?: string[]; overflow?: boolean }
/** `null` means "anything may have changed" (overflow). */
export type FsListener = (paths: readonly string[] | null) => void;

// fsSubscribe / fsUnsubscribe and the "fs" frame come from the managers socket (phase 4 T1/T3); typed here until its types list them.
interface FsSocket { on(event: "fs", cb: (f: FsFrame) => void): () => void; fsSubscribe(root: string): void; fsUnsubscribe(root: string): void }

const hubs = new WeakMap<ManagersSocket, Map<string, Set<FsListener>>>();

/** Listens to file changes in `root`; every listener of a root shares one subscription, dropped with the last one. Returns the stop function. */
export function watchFs(socket: ManagersSocket, root: string, cb: FsListener): () => void {
  const s = socket as unknown as FsSocket;
  let roots = hubs.get(socket);
  if (!roots) {
    const map = new Map<string, Set<FsListener>>();
    roots = map;
    hubs.set(socket, map);
    s.on("fs", (f) => { for (const l of [...(map.get(f.root) ?? [])]) l(f.overflow ? null : (f.paths ?? [])); });
  }
  const set = roots.get(root) ?? new Set<FsListener>();
  if (set.size === 0) { roots.set(root, set); s.fsSubscribe(root); }
  set.add(cb);
  return () => {
    set.delete(cb);
    if (set.size === 0) { roots.delete(root); s.fsUnsubscribe(root); }
  };
}

/** `cb` runs for every change batch in `root` (the latest `cb` is used without resubscribing). */
export function useFsEvents(root: string, cb: FsListener): void {
  const socket = useManagersSocket();
  const latest = useRef(cb);
  latest.current = cb;
  useEffect(() => watchFs(socket, root, (p) => latest.current(p)), [socket, root]);
}

import { useSyncExternalStore } from "react";
import type { QuickMode } from "../../voice/quick.types.ts";

// The on screen mode of each chat, as the dashboard last told it (docs/plans/on-screen-mode-t2674.md, D2). In the first load: tiny.

const modes = new Map<string, QuickMode>();
/** When each chat's mode was last set by an answer, not by a read. */
const setAt = new Map<string, number>();
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export const screenMode = (managerId: string): QuickMode | null => modes.get(managerId) ?? null;

export function useScreenMode(managerId: string): QuickMode | null {
  const get = () => screenMode(managerId);
  return useSyncExternalStore(subscribe, get, get);
}

/** `undefined`: nothing is told. `askedAt` (performance.now() when a read was sent): a read older than the last answer is dropped. */
export function setScreenMode(managerId: string, mode: QuickMode | null | undefined, askedAt?: number): void {
  if (mode === undefined) return;
  if (askedAt === undefined) setAt.set(managerId, performance.now());
  else if (askedAt < (setAt.get(managerId) ?? 0)) return;
  // The same mode again keeps its object, so nothing draws.
  if (JSON.stringify(mode) === JSON.stringify(screenMode(managerId))) return;
  if (mode) modes.set(managerId, mode);
  else modes.delete(managerId);
  subs.forEach((f) => f());
}

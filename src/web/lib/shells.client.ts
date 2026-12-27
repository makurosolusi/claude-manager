// Reads and writes of a manager's background shells (/api/managers/:id/shells) and the pollers that keep the chip and the drawer fresh.
import { useEffect, useState } from "react";
import type { ShellInfo } from "../../host/shells.types.ts";
import { sendJson } from "./api.write.ts";
import { startVisiblePoll, type PollDoc, type PollTimers } from "./poll.visible.ts";
import { useManagersSocket } from "./use.managers.ts";
import { apiJson } from "./workspace.files.ts";
import { useKeyEffect } from "./key.effect.use.ts";
import { useHeld } from "./held.use.ts";
import { heldName } from "./workspace.dock.read.ts";

/** How often the open drawer re-reads the output tail. */
export const SHELL_TAIL_MS = 2000;
/** How often the chips re-read the shell list while a shell runs. */
export const SHELL_LIST_MS = 5000;
/** How often they re-read it while the chat is at rest and no shell runs. */
export const SHELL_IDLE_MS = 30_000;
/** A chat counts as working this long after its last event. */
const SHELL_BUSY_MS = 60_000;

export interface ShellTail { text: string; size: number }

const base = (managerId: string) => `/api/managers/${encodeURIComponent(managerId)}/shells`;
export const fetchShells = (managerId: string) => apiJson<ShellInfo[]>("GET", base(managerId));
export const fetchShellTail = (managerId: string, taskId: string) => apiJson<ShellTail>("GET", `${base(managerId)}/${encodeURIComponent(taskId)}/tail`);
/** Owner only: the API refuses agents. The body is `{}` because the write guard answers 415 to a request without a JSON content-type; If-Match is the wildcard the header check needs. */
export const stopShell = (managerId: string, taskId: string) => sendJson<unknown>("POST", `${base(managerId)}/${encodeURIComponent(taskId)}/stop`, {}, "*");

/** Owner only: removes one finished shell's row; the process is not touched. */
export const dismissShell = (managerId: string, taskId: string) => sendJson<unknown>("POST", `${base(managerId)}/${encodeURIComponent(taskId)}/dismiss`, {}, "*");

/**
 * Reads once now, then every `ms` while the tab is visible, until the returned stop is called. A failed read goes to `onError`
 * and the next tick tries again. `doc` and `timers` are injectable for tests.
 */
export function startPolling<T>(read: () => Promise<T>, onData: (v: T) => void, onError: (e: unknown) => void, ms: number | (() => number), doc?: PollDoc, timers?: PollTimers): () => void {
  let live = true;
  const load = () => read().then((v) => { if (live) onData(v); }, (e: unknown) => { if (live) onError(e); });
  void load();
  const stop = startVisiblePoll(load, ms, doc, timers);
  return () => { live = false; stop(); };
}

const warn = (what: string) => (e: unknown) => console.warn(`${what} failed: ${e instanceof Error ? e.message : String(e)}`);

/** How long until the list is read again: soon while a shell can start, run or end, else seldom (a chat at rest starts none). */
export const shellListDelay = (busy: boolean, list: readonly Pick<ShellInfo, "endedAt">[]): number => (busy || list.some((s) => s.endedAt === undefined) ? SHELL_LIST_MS : SHELL_IDLE_MS);

/** The manager's shells, refreshed while `active` (a shell runs or the board is open); nothing is fetched or polled otherwise. The first event of a chat that was at rest reads them at once. */
export function useShells(managerId: string, active: boolean): ShellInfo[] {
  const socket = useManagersSocket();
  // Held per manager; not in view.tab.allow.ts, so a reload keeps no command text.
  const { data, hold } = useHeld<ShellInfo[]>(heldName("card:shells", managerId), active);
  const [readOf, setReadOf] = useState<string>();
  useEffect(() => {
    if (!active) return;
    let now: readonly ShellInfo[] = [];
    let movedAt = 0;
    const busy = () => Date.now() - movedAt < SHELL_BUSY_MS;
    const poll = () => startPolling(() => fetchShells(managerId), (v) => { now = v; hold(v); setReadOf(managerId); }, warn("shells read"), () => shellListDelay(busy(), now));
    let stop = poll();
    const off = socket.on("ev", (f: { managerId?: string }) => {
      if (f.managerId !== managerId) return;
      const rested = !busy();
      movedAt = Date.now();
      if (rested) { stop(); stop = poll(); }
    });
    return () => { off(); stop(); setReadOf(undefined); };
  }, [socket, managerId, active, hold]);
  if (!active || !data) return [];
  // An old row never says a shell runs: until this read only the ended ones.
  return readOf === managerId ? data : data.filter((s) => s.endedAt !== undefined);
}

/** The output tail of one shell, polled every 2 s while `open` (the drawer is up and the shell still runs); nothing is polled otherwise. */
export function useShellTail(managerId: string, taskId: string | null, open: boolean): { tail: ShellTail | null; error: string | null } {
  const [state, setState] = useState<{ tail: ShellTail | null; error: string | null }>({ tail: null, error: null });
  // Another shell starts from nothing; the same shell that ended keeps its last tail on screen.
  useKeyEffect(() => { setState({ tail: null, error: null }); }, [managerId, taskId]);
  useEffect(() => {
    if (!open || !taskId) return;
    return startPolling(() => fetchShellTail(managerId, taskId), (tail) => setState({ tail, error: null }), (e) => setState((s) => ({ ...s, error: e instanceof Error ? e.message : String(e) })), SHELL_TAIL_MS);
  }, [managerId, taskId, open]);
  return state;
}

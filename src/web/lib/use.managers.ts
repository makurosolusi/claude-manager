import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Approval } from "../../host/approvals.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { deviceNames, listApprovals, listDevices, listPolicyRequests } from "./managers.client.ts";
import { needsYou } from "./managers.model.ts";
import { ManagersSocket } from "./managers.socket.ts";
import { startVisiblePoll } from "./poll.visible.ts";

/** Fallback refresh: approval frames only reach sockets subscribed to a manager, the nav badge subscribes to none. */
export const INBOX_POLL_MS = 5000;

let socket: ManagersSocket | null = null;
let users = 0;

/** Counts one user of the shared socket; the returned function takes it off again. */
function holdSocket(): () => void {
  users++;
  return () => {
    if (--users > 0) return;
    setTimeout(() => {
      if (users === 0) { socket?.close(); socket = null; }
    }, 0);
  };
}

/** App-wide socket, created on first use and closed once the last user unmounts (a remount in the same tick keeps it). */
export function useManagersSocket(): ManagersSocket {
  const current = (socket ??= new ManagersSocket());
  useEffect(holdSocket, []);
  return current;
}

/** For an effect: calls `fn` when a linked device's list of managers arrived or changed (`id` is one per change). Returns the way to stop. */
export function onPeerDirectory(fn: (id: string) => void): () => void {
  const off = (socket ??= new ManagersSocket()).on("peerDirectory", (e: { id: string }) => fn(e.id));
  const release = holdSocket();
  return () => { off(); release(); };
}

/** Closes the shared socket (tests): a static render opens it but runs no effect that would ever close it. */
export function closeManagersSocket(): void {
  socket?.close();
  socket = null;
}

export interface Inbox {
  approvals: Approval[];
  requests: RequestView[];
  /** First failed fetch of the latest round (a `ManagersApiError` with `startHost` = host down). */
  error: Error | null;
  loaded: boolean;
}

// One inbox for the whole app: the nav badge and the page read the same state and share one fetch loop.
let inbox: Inbox = { approvals: [], requests: [], error: null, loaded: false };
const inboxListeners = new Set<() => void>();
let stopInbox: (() => void) | null = null;

async function loadInbox(): Promise<void> {
  const [a, r] = await Promise.allSettled([listApprovals(), listPolicyRequests()]);
  const failed = [a, r].find((x): x is PromiseRejectedResult => x.status === "rejected");
  inbox = {
    approvals: a.status === "fulfilled" ? a.value.items : inbox.approvals,
    requests: r.status === "fulfilled" ? (r.value.requests as RequestView[]) : inbox.requests,
    error: failed ? (failed.reason instanceof Error ? failed.reason : new Error(String(failed.reason))) : null,
    loaded: true,
  };
  inboxListeners.forEach((fn) => fn());
}

/** Asks the shared inbox to refetch now (after an answer); a no-op while nothing is mounted. */
export const refreshInbox = (): void => { if (stopInbox) void loadInbox(); };

/** Starts the fetch loop for the first subscriber and stops it with the last. */
export function subscribeInbox(socket: ManagersSocket, listener: () => void): () => void {
  inboxListeners.add(listener);
  if (!stopInbox) {
    void loadInbox();
    const offs = (["approval", "resolved", "inbox", "connection"] as const).map((e) => socket.on(e, () => void loadInbox()));
    const stopPoll = startVisiblePoll(loadInbox, INBOX_POLL_MS);
    stopInbox = () => { offs.forEach((off) => off()); stopPoll(); };
  }
  return () => {
    inboxListeners.delete(listener);
    if (inboxListeners.size === 0) { stopInbox?.(); stopInbox = null; }
  };
}

export const getInbox = (): Inbox => inbox;

/** Pending approvals and policy requests, refreshed by socket frames, `refreshInbox` and a visibility-gated slow poll. */
export function useInbox(): Inbox {
  const socket = useManagersSocket();
  const subscribe = useCallback((fn: () => void) => subscribeInbox(socket, fn), [socket]);
  return useSyncExternalStore(subscribe, getInbox, getInbox);
}

/** Number of things waiting for the owner (pending approvals + pending policy requests). */
export const countNeedsYou = (i: Pick<Inbox, "approvals" | "requests">): number => needsYou(i.approvals, i.requests, []).length;

export const useNeedsYouCount = (): number => countNeedsYou(useInbox());

/** Device id → name for "answered by" labels; empty until loaded or when the list is unavailable. */
export function useDeviceNames(): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    listDevices().then((r) => alive && setNames(deviceNames(r.devices)), (e: unknown) => console.warn(`device names unavailable: ${(e as Error).message}`));
    return () => { alive = false; };
  }, []);
  return names;
}

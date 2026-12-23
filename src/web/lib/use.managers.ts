import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Approval } from "../../host/approvals.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { getSession } from "./api.write.ts";
import { deviceNames, listApprovals, listDevices, listPolicyRequests } from "./managers.client.ts";
import { ManagersSocket } from "./managers.socket.ts";
import { startVisiblePoll } from "./poll.visible.ts";

/** Asked again this often only while no event can arrive: the socket is down, the last read failed, or the dashboard is read-only. */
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
    let up = socket.you != null; // a socket that connected before tells no more
    void loadInbox();
    const offs = [
      ...(["approval", "resolved", "inbox", "work"] as const).map((e) => socket.on(e, () => void loadInbox())),
      socket.on("connection", (e: { up: boolean }) => { up = e.up; void loadInbox(); }),
    ];
    const stopPoll = startVisiblePoll(() => (!up || inbox.error || getSession()?.token === null ? loadInbox() : undefined), INBOX_POLL_MS);
    stopInbox = () => { offs.forEach((off) => off()); stopPoll(); };
  }
  return () => {
    inboxListeners.delete(listener);
    if (inboxListeners.size === 0) { stopInbox?.(); stopInbox = null; }
  };
}

export const getInbox = (): Inbox => inbox;

/** The cards of the pending approvals and policy requests, refreshed by socket frames and `refreshInbox`. How many things wait is `useNeeds().count`. */
export function useInbox(): Inbox {
  const socket = useManagersSocket();
  const subscribe = useCallback((fn: () => void) => subscribeInbox(socket, fn), [socket]);
  return useSyncExternalStore(subscribe, getInbox, getInbox);
}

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

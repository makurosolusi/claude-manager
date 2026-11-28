import { useEffect, useState } from "react";
import type { Approval } from "../../host/approvals.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { deviceNames, listApprovals, listDevices, listPolicyRequests } from "./managers.client.ts";
import { needsYou } from "./managers.model.ts";
import { ManagersSocket } from "./managers.socket.ts";

/** Fallback refresh: approval frames only reach sockets subscribed to a manager, the nav badge subscribes to none. */
export const INBOX_POLL_MS = 5000;

let socket: ManagersSocket | null = null;
let users = 0;

/** App-wide socket, created on first use and closed once the last user unmounts (a remount in the same tick keeps it). */
export function useManagersSocket(): ManagersSocket {
  const current = (socket ??= new ManagersSocket());
  useEffect(() => {
    users++;
    return () => {
      if (--users > 0) return;
      setTimeout(() => {
        if (users === 0) { socket?.close(); socket = null; }
      }, 0);
    };
  }, []);
  return current;
}

const refreshers = new Set<() => void>();
/** Asks every mounted inbox to refetch now (after an answer). */
export const refreshInbox = (): void => refreshers.forEach((fn) => fn());

export interface Inbox {
  approvals: Approval[];
  requests: RequestView[];
  /** First failed fetch of the latest round (a `ManagersApiError` with `startHost` = host down). */
  error: Error | null;
  loaded: boolean;
}

/** Pending approvals and policy requests, refreshed by socket frames, `refreshInbox` and a slow poll. */
export function useInbox(): Inbox {
  const socket = useManagersSocket();
  const [state, setState] = useState<Inbox>({ approvals: [], requests: [], error: null, loaded: false });
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [a, r] = await Promise.allSettled([listApprovals(), listPolicyRequests()]);
      if (!alive) return;
      const failed = [a, r].find((x): x is PromiseRejectedResult => x.status === "rejected");
      setState((s) => ({
        approvals: a.status === "fulfilled" ? a.value.items : s.approvals,
        requests: r.status === "fulfilled" ? (r.value.requests as RequestView[]) : s.requests,
        error: failed ? (failed.reason instanceof Error ? failed.reason : new Error(String(failed.reason))) : null,
        loaded: true,
      }));
    };
    void load();
    refreshers.add(load);
    const offs = (["approval", "resolved", "inbox", "connection"] as const).map((e) => socket.on(e, () => void load()));
    const timer = setInterval(() => void load(), INBOX_POLL_MS);
    return () => { alive = false; refreshers.delete(load); offs.forEach((off) => off()); clearInterval(timer); };
  }, [socket]);
  return state;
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

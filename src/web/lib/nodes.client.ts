import { useEffect, useState } from "react";
import type { NodeLive, NodeSummary, ReportView } from "../../nodes/nodes.view.types.ts";
import { sendJson } from "./api.write.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtRelative } from "./format.ts";
import { fmtBytes } from "./machine.ts";
import { apiJson } from "./workspace.files.ts";

export const NODES_PATH = "/api/nodes";
export type { NodeLive, NodeSummary, ReportView };

/** Answer of GET /api/nodes/:name/reports: text the remote machine wrote, with the server's notice line. */
export interface NodeReports { untrusted: true; notice: string; reports: ReportView[]; total: number }

export const nodePathOf = (name: string, tail = "") => `${NODES_PATH}/${encodeURIComponent(name)}${tail}`;
/** The store has no etag, so If-Match is the wildcard the header check needs (as in jobs.client). */
const write = <T>(method: "POST" | "DELETE", path: string, body?: unknown) => sendJson<T>(method, path, body, "*");

export const fetchNodes = () => apiJson<{ nodes: NodeSummary[] }>("GET", NODES_PATH);
export const fetchNodeReports = (name: string) => apiJson<NodeReports>("GET", nodePathOf(name, "/reports"));
export const fetchNodeStatus = (name: string) => apiJson<NodeLive>("GET", nodePathOf(name, "/status"));
export const addNode = (name: string, alias: string) => write<{ node: NodeSummary; warning: string | null }>("POST", NODES_PATH, { name, alias });
export const removeNode = (name: string) => write<{ removed: string; warning: string | null }>("DELETE", nodePathOf(name));
export const setAttended = (name: string, on: boolean) => write<{ name: string; attended: boolean }>("POST", nodePathOf(name, "/attended"), { on });
export const ackReports = (name: string, target: { ids: string[] } | { all: true }) => write<{ acked: number }>("POST", nodePathOf(name, "/ack"), target);

/** One word for the node's state and a tone; live data, once fetched, wins over the stored row. */
export function statusOf(s: Pick<NodeSummary, "online" | "mismatch">, live?: Pick<NodeLive, "online" | "mismatch"> | null): { text: string; tone: ToneKey } {
  const now = live ?? s;
  if (now.mismatch) return { text: "Protocol mismatch", tone: "danger" };
  return now.online ? { text: "Online", tone: "success" } : { text: "Offline", tone: "neutral" };
}

/** The Claude sign-in as shown: null means the node could not say (not readable over ssh), which is Unknown and never "not signed in". */
export function signInView(signedIn: boolean | null | undefined): { text: string; tone: ToneKey } {
  if (signedIn == null) return { text: "Unknown", tone: "neutral" };
  return signedIn ? { text: "Signed in", tone: "success" } : { text: "Not signed in", tone: "warning" };
}

/** Free disk as "12.3 GB", or "—" when the node did not say. */
export const diskText = (bytes: number | null | undefined): string => (bytes == null ? "—" : fmtBytes(bytes));

/** "5m ago", or "never" for a node not seen yet. */
export const seenText = (ms: number | null, now: number): string => (ms == null ? "never" : fmtRelative(new Date(ms).toISOString(), now));

/** Loads with the page token (these routes are token-guarded; useApi sends none) on mount and whenever `tick` changes; keeps the old data while it reloads. No timers. */
export function useNodeRead<T>(load: () => Promise<T>, tick: number): { data?: T; error?: Error; loading: boolean; /** The tick `data` was loaded for: children keyed by that data should follow it, not the newer `tick` still in flight. */ loadedTick?: number } {
  const [state, setState] = useState<{ data?: T; error?: Error; loading: boolean; loadedTick?: number }>({ loading: true });
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    load().then(
      (data) => alive && setState({ data, loading: false, loadedTick: tick }),
      (e: unknown) => alive && setState((s) => ({ ...s, error: e instanceof Error ? e : new Error(String(e)), loading: false })),
    );
    return () => { alive = false; };
    // `load` is a fresh closure each render; only the tick reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
  return state;
}

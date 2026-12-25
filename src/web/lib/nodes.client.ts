import { useEffect, useState } from "react";
import type { NodeLive, NodeReports, NodeSummary, ReportView } from "../../nodes/nodes.view.types.ts";
import { sendJson } from "./api.write.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtRelative } from "./format.ts";
import { fmtBytes } from "./machine.ts";
import { REMOTES_SAY } from "./remotes.words.ts";
import { apiJson } from "./workspace.files.ts";
import { withQuery } from "./api.client.ts";

export const NODES_PATH = "/api/nodes";
export type { NodeLive, NodeReports, NodeSummary, ReportView };

export const nodePathOf = (name: string, tail = "") => `${NODES_PATH}/${encodeURIComponent(name)}${tail}`;
/** The store has no etag, so If-Match is the wildcard the header check needs (as in jobs.client). */
const write = <T>(method: "POST" | "DELETE", path: string, body?: unknown) => sendJson<T>(method, path, body, "*");

export const fetchNodes = () => apiJson<{ nodes: NodeSummary[] }>("GET", NODES_PATH);
/** Which page of a node's reports to read; no query = the server's defaults. */
export interface ReportsQuery { limit?: number; offset?: number; kind?: string; status?: "unread" | "all" }
/** One page of a node's reports (unread first); text the remote wrote. */
export const fetchNodeReports = (name: string, q: ReportsQuery = {}) => apiJson<NodeReports>("GET", withQuery(nodePathOf(name, "/reports"), { ...q }));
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
  const say = REMOTES_SAY();
  if (signedIn == null) return { text: say.unknown, tone: "neutral" };
  return signedIn ? { text: say.signedIn, tone: "success" } : { text: say.signedOut, tone: "warning" };
}

/** Free disk as "12.3 GB", or "Not reported" when the node did not say. */
export const diskText = (bytes: number | null | undefined): string => (bytes == null ? REMOTES_SAY().notSaid : fmtBytes(bytes));

/** "5m ago", or "never" for a node not seen yet. */
export const seenText = (ms: number | null, now: number): string => (ms == null ? REMOTES_SAY().never : fmtRelative(new Date(ms).toISOString(), now));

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

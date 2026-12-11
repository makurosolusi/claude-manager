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

/** Free disk as "12.3 GB", or "—" when the node did not say. */
export const diskText = (bytes: number | null | undefined): string => (bytes == null ? "—" : fmtBytes(bytes));

/** "5m ago", or "never" for a node not seen yet. */
export const seenText = (ms: number | null, now: number): string => (ms == null ? "never" : fmtRelative(new Date(ms).toISOString(), now));

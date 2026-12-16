import type { ToneKey } from "./color.tokens.ts";
import type { NodeSummary, TunnelView } from "../../nodes/nodes.view.types.ts";

/** The filter chips of the Remotes page. */
export type RemoteFilter = "all" | "online" | "attention";
export const REMOTE_FILTERS: readonly { id: RemoteFilter; label: string }[] = [{ id: "all", label: "All" }, { id: "online", label: "Online" }, { id: "attention", label: "Needs attention" }];

/** The four numbers of the summary strip. */
export interface RemotesSummary { remotes: number; online: number; unread: number; blockers: number }

/** Counts for the strip: remotes, online ones, unread reports and blockers. */
export function summarize(nodes: readonly NodeSummary[]): RemotesSummary {
  return nodes.reduce<RemotesSummary>((s, n) => ({ remotes: s.remotes + 1, online: s.online + (n.online ? 1 : 0), unread: s.unread + n.unacked, blockers: s.blockers + n.blockers }), { remotes: 0, online: 0, unread: 0, blockers: 0 });
}

/** The page's summary line: "2 remotes · 1 online · 1 blocker" (blockers only when there are any). */
export function remotesLine(s: RemotesSummary): string {
  return [
    `${s.remotes} ${s.remotes === 1 ? "remote" : "remotes"}`,
    `${s.online} online`,
    s.blockers > 0 && `${s.blockers} ${s.blockers === 1 ? "blocker" : "blockers"}`,
  ].filter(Boolean).join(" · ");
}

const tunnelBroken = (t?: Pick<TunnelView, "state">) => t?.state === "down" || t?.state === "reconnecting";

/** A remote needs a look: offline, a protocol mismatch, a blocker or ask waiting, or its tunnel is out. */
export function needsAttention(n: NodeSummary, t?: Pick<TunnelView, "state">): boolean {
  return !n.online || n.mismatch || n.blockers > 0 || n.asks > 0 || tunnelBroken(t);
}

/** The health dot: one tone and a word (also its accessible name). */
export function healthOf(n: NodeSummary, t?: Pick<TunnelView, "state">): { tone: ToneKey; label: string } {
  if (n.mismatch) return { tone: "danger", label: "Protocol mismatch" };
  if (!n.online) return { tone: "danger", label: "Offline" };
  if (n.blockers > 0) return { tone: "danger", label: "Blocked" };
  if (n.asks > 0 || tunnelBroken(t) || n.drift === "behind") return { tone: "warning", label: "Needs attention" };
  return { tone: "success", label: "Healthy" };
}

const rank = (n: NodeSummary, t?: Pick<TunnelView, "state">): number => (n.blockers > 0 || n.mismatch ? 0 : needsAttention(n, t) ? 1 : 2);

/** Search (name, ssh address, version; case-insensitive) and chip filter, then sort: blocked first, then needing attention, then by name. */
export function visibleRemotes(nodes: readonly NodeSummary[], tunnels: ReadonlyMap<string, Pick<TunnelView, "state">>, query: string, filter: RemoteFilter): NodeSummary[] {
  const q = query.trim().toLowerCase();
  const hit = (n: NodeSummary) => !q || [n.name, n.alias, n.version ? `v${n.version}` : ""].some((s) => s.toLowerCase().includes(q));
  const pass = (n: NodeSummary) => filter === "all" || (filter === "online" ? n.online : needsAttention(n, tunnels.get(n.name)));
  return nodes.filter((n) => hit(n) && pass(n)).sort((a, b) => rank(a, tunnels.get(a.name)) - rank(b, tunnels.get(b.name)) || a.name.localeCompare(b.name));
}

/** The warning next to a version that differs from this laptop's; null when same or unknown. */
export function driftText(drift: NodeSummary["drift"]): string | null {
  return drift === "behind" ? "Older than this laptop: update claude-manager there" : drift === "ahead" ? "Newer than this laptop" : null;
}

/** Latency history as the sparkline needs it: the median of the answered probes and how many were missed. */
export function latencySummary(history: readonly (number | null)[] | undefined): { median: number | null; missed: number; max: number } {
  const ok = (history ?? []).filter((v): v is number => v !== null).sort((a, b) => a - b);
  const missed = (history ?? []).length - ok.length;
  return { median: ok.length ? ok[Math.floor(ok.length / 2)]! : null, missed, max: ok.length ? ok[ok.length - 1]! : 0 };
}

/** One line for a tunnel: what it is doing and why not, in plain words. */
export function tunnelLine(t: TunnelView | undefined, hostRunning: boolean): string | null {
  if (!hostRunning) return "The background service is off, so no tunnel runs.";
  return t && (t.state === "reconnecting" || t.state === "down") ? (t.reason ?? "The tunnel is not up.") : null;
}

/** The suggested name for a new remote: the ssh alias made into letters, digits and . _ - (the server's own name rule). */
export function suggestName(alias: string): string {
  return alias.trim().replace(/^.*@/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 63);
}

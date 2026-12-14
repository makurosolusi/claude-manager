import { AUTH_RETRY_MS, lastLine } from "./nodes.supervisor.stream.ts";
import type { TunnelView } from "./nodes.view.types.ts";

// Views and bookkeeping of the remotes supervisor: what a tunnel (or port forward) reports, its probe history ring and why its ssh ended.

/** Probe latencies kept per tunnel for the sparkline. */
export const HISTORY_MAX = 30;
/** Consecutive "nothing listens behind the forward" probes before it is reported. */
export const NOT_LISTENING_WARN_AFTER = 2;

/** A tunnel view plus what a port forward adds; `remoteHost`, `listening`, `blocked` and `suggested` are set on forwards only. */
export type SupervisedView = TunnelView & { remoteHost?: string; listening?: boolean | null; blocked?: "port-in-use" | null; suggested?: number | null };

/** The entry fields a view reads. */
export interface ViewSource {
  name: string; localPort: number; remotePort: number; state: TunnelView["state"]; reason: string | null; nextRetryAt: number | null; outageSince: number | null;
  latencyMs: number | null; label?: string | null; history: (number | null)[];
  remoteHost?: string; listening: boolean | null; blocked: "port-in-use" | null; suggested: number | null;
}

/** The pushed view of one entry. */
export function viewOf(e: ViewSource): SupervisedView {
  const v: SupervisedView = {
    name: e.name, localPort: e.localPort, remotePort: e.remotePort, state: e.state, reason: e.reason, nextRetryAt: e.nextRetryAt, outageSince: e.outageSince,
    latencyMs: e.latencyMs, label: e.label ?? null, history: [...e.history],
  };
  if (e.remoteHost !== undefined) Object.assign(v, { remoteHost: e.remoteHost, listening: e.listening, blocked: e.blocked, suggested: e.suggested });
  return v;
}

/** Appends one probe latency (null = a miss) and keeps the last HISTORY_MAX. */
export function pushHistory(h: (number | null)[], latencyMs: number | null): void {
  h.push(latencyMs);
  if (h.length > HISTORY_MAX) h.splice(0, h.length - HISTORY_MAX);
}

/** Why the tunnel ssh ended, in the owner's words; auth failures retry on the fixed AUTH_RETRY_MS; `inUse` = the local port is held by another program. */
export function exitReason(code: number, err: string, e: { alias: string; localPort: number }): { reason: string; fixedMs?: number; inUse?: true } {
  if (/Permission denied/i.test(err)) return { reason: "ssh authentication failed (is the key loaded?)", fixedMs: AUTH_RETRY_MS };
  if (/Address already in use|cannot listen/i.test(err)) return { reason: `local port ${e.localPort} is used by another program`, inUse: true };
  const last = lastLine(err);
  return { reason: `ssh to ${e.alias} ended (exit ${code})${last ? `: ${last}` : ""}` };
}

/** The owner-facing line when a forward's tunnel is up but nothing answers on the remote side. */
export const notListeningReason = (host: string, port: number): string =>
  `nothing is listening on ${host}:${port} there; if the server listens on IPv6 only, re-add the forward with --host localhost`;

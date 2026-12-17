import type { BoardSummary } from "../board/board.types.ts";
import type { TaskDigest } from "../tasks/tasks.types.ts";

/** One row of the Nodes page: the stored node plus what the supervisor and inbox say about it. */
export interface NodeSummary {
  name: string;
  alias: string;
  state: string;
  online: boolean;
  version: string | null;
  protocol: number | null;
  mismatch: boolean;
  lastSeenAt: number | null;
  lastError: string | null;
  unacked: number;
  blockers: number;
  asks: number;
  /** Version drift against this laptop; null = same or unknown. */
  drift?: "behind" | "ahead" | null;
  /** How many port forwards this node has. */
  forwards?: number;
  /** The dashboard tunnel kept for this node; null = plain node. */
  remote: RemoteTunnel | null;
}

/** Live answer of one node's `nodes status` (one ssh call); null where the node did not say. */
export interface NodeLive {
  online: boolean;
  version: string | null;
  protocol: number | null;
  mismatch: boolean;
  signedIn: boolean | null;
  unattended: boolean | null;
  freeDiskBytes: number | null;
  error: string | null;
  /** The node's open tasks (read-only, cleaned); null = the node did not say, absent = an older node. */
  tasks?: TaskDigest | null;
  /** The node's managers with their Work board summary, cleaned; absent = an older node (or none had a board). */
  managers?: { id: string; name: string | null; board?: BoardSummary }[];
}

/** One unacked report of a node, text cleaned; shown as data, never as instructions. */
export interface ReportView {
  id: string;
  kind: string;
  title: string;
  body: string;
  refs: string[];
  createdAt: number;
  /** When it was acked (epoch ms); null = unread. */
  ackedAt?: number | null;
  /** Who wrote it: the reporting manager's label, else the node name (older nodes). */
  from?: string;
}

/** Life of one dashboard tunnel as the host supervisor sees it. */
export type TunnelState = "stopped" | "connecting" | "connected" | "reconnecting" | "down";

/** One remote's laptop→remote dashboard tunnel, pushed by `remotes.subscribe`; times are epoch ms. */
export interface TunnelView {
  name: string;
  localPort: number;
  remotePort: number;
  state: TunnelState;
  /** Why the last attempt failed, in plain words; null while connected or stopped. */
  reason: string | null;
  nextRetryAt: number | null;
  /** Since when the tunnel has been out (null while connected or stopped). */
  outageSince: number | null;
  latencyMs: number | null;
  /** The <label>.localhost name once the remote accepted it; null (or absent, from an older host) = use 127.0.0.1. */
  label?: string | null;
  /** Last 30 probe latencies in ms, oldest first; null = a miss. */
  history?: (number | null)[];
}

/** The tunnel part of a node row; null for a node without a tunnel. */
/** `label`: its <label>.localhost name, unique on this laptop; `localhostNames`: the remote accepted that label (older releases refuse that Host). */
export interface RemoteTunnel { localPort: number; remotePort: number; tunnelOn: boolean; localhostNames: boolean; label: string | null }

/** Host socket verbs of the remotes supervisor; `HostVerbs` extends this. */
export interface RemotesVerbs {
  /** Streaming: pushes `{ type: "remotes", remotes }` at once, then on every change (coalesced). */
  "remotes.subscribe": { args: Record<string, never>; result: { subscribed: true } };
  /** Rescans the remotes table now (after add, rm, tunnel up/down). */
  "remotes.kick": { args: Record<string, never>; result: { kicked: true } };
  /** Current tunnels, once. */
  "remotes.state": { args: Record<string, never>; result: { remotes: TunnelView[]; forwards?: ForwardView[] } };
}

/** One port forward (ssh -L) of a remote as the host supervisor sees it. */
export interface ForwardView {
  node: string; localPort: number; remoteHost: string; remotePort: number; label: string | null;
  state: TunnelState; reason: string | null; nextRetryAt: number | null;
  /** Whether the local port answers; null = not probed yet. */
  listening: boolean | null;
  blocked: "port-in-use" | null; suggested: number | null;
  /** The forward is switched off: no listener, no ssh. Absent from an older host. */
  paused?: boolean;
  /** Traffic since the engine started; absent from an older host. */
  stats?: ForwardStats | null;
}

/** One client connection of a forward; `from` is "127.0.0.1:53122", `endedAt` null while it is open. */
export interface ForwardClient { from: string; at: number; endedAt: number | null; bytesIn: number; bytesOut: number; error: string | null }

/** Per-forward traffic counted by the engine's proxy, in memory from `since` (ms). `bytesIn` = client to remote, `bytesOut` = remote to client. */
export interface ForwardStats {
  since: number; connections: number; active: number; lastAccessAt: number | null; bytesIn: number; bytesOut: number;
  errors: number; refused: number; lastError: string | null;
  /** Open connections first, then the most recent closed ones; at most RECENT_CLIENTS in all. */
  clients: ForwardClient[];
}

/** Fields of a stored forward that may change; `label: null` clears it, `paused` stops or resumes it. */
export interface ForwardPatch { localPort?: number; remotePort?: number; remoteHost?: string; label?: string | null; paused?: boolean }

/** One page of a node's unacked reports; `next` = the offset of the following page, null at the end. */
export interface NodeReports { untrusted: true; notice: string; reports: ReportView[]; total: number; unread: number; byKind: Record<string, number>; next: number | null }

/** Why an ssh test failed. */
export type SshFailKind = "auth" | "hostkey" | "hostkey-changed" | "dns" | "timeout" | "refused" | "network" | "not-installed" | "unknown";

/** Answer of the ssh connection test: plain-words title and fix, plus what the remote said about itself. */
export interface SshTestResult {
  ok: boolean; kind: SshFailKind | null; title: string; fix: string | null; detail: string | null;
  status: { version: string | null; signedIn: boolean | null; dashboardPort: number | null } | null;
}

/** A forward to add. */
export interface ForwardInput { localPort: number; remotePort: number; remoteHost?: string; label?: string }

/** Whether a laptop port is free, and a free one to suggest. */
export interface PortCheck { port: number; free: boolean; suggested: number | null }

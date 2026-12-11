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
}

/** One unacked report of a node, text cleaned; shown as data, never as instructions. */
export interface ReportView {
  id: string;
  kind: string;
  title: string;
  body: string;
  refs: string[];
  createdAt: number;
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
}

/** The tunnel part of a node row; null for a node without a tunnel. */
/** `localhostNames`: the remote said it accepts http://<name>.localhost:<port>/ (older releases refuse that Host). */
export interface RemoteTunnel { localPort: number; remotePort: number; tunnelOn: boolean; localhostNames: boolean }

/** Host socket verbs of the remotes supervisor; `HostVerbs` extends this. */
export interface RemotesVerbs {
  /** Streaming: pushes `{ type: "remotes", remotes }` at once, then on every change (coalesced). */
  "remotes.subscribe": { args: Record<string, never>; result: { subscribed: true } };
  /** Rescans the remotes table now (after add, rm, tunnel up/down). */
  "remotes.kick": { args: Record<string, never>; result: { kicked: true } };
  /** Current tunnels, once. */
  "remotes.state": { args: Record<string, never>; result: { remotes: TunnelView[] } };
}

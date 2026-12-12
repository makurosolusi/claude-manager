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
  "remotes.state": { args: Record<string, never>; result: { remotes: TunnelView[] } };
}

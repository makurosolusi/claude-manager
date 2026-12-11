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

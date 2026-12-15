/** Wire protocol version this build speaks. */
export const PROTOCOL = 1;
/** Protocol versions this build can read; anything else marks the node incompatible. */
export const SUPPORTED_PROTOCOLS: readonly number[] = [1];

/** Report kinds a node may emit. */
export const KINDS = ["progress", "done", "blocker", "ask", "approval", "alert"] as const;
/** One report kind. */
export type Kind = (typeof KINDS)[number];

/** Max characters in a report title. */
export const TITLE_MAX = 120;
/** Max characters in a report body. */
export const BODY_MAX = 4000;
/** Max refs per report. */
export const REFS_MAX = 10;
/** Max characters per ref. */
export const REF_MAX = 200;
/** Days an outbox row is kept. */
export const RETENTION_DAYS = 14;
/** Max outbox rows kept before the oldest are pruned. */
export const OUTBOX_ROW_CAP = 5000;
/** Max items per stream batch. */
export const BATCH_MAX = 100;
/** Max bytes in one stream line (1 MiB). */
export const LINE_MAX_BYTES = 1024 * 1024;
/** Milliseconds between stream heartbeats. */
export const HEARTBEAT_MS = 15000;
/** Milliseconds between outbox polls by the follower. */
export const POLL_MS = 1000;

/** One report in a node's outbox. */
export interface OutboxItem {
  id: string;
  v: number;
  kind: Kind;
  title: string;
  body: string;
  refs: string[];
  managerId?: string;
  /** The reporting manager's permanent label ("<machine> · <folder>"); absent from older nodes. */
  label?: string;
  project?: string;
  createdAt: number;
  rowid: number;
  /** When the node itself sent this to the owner's Telegram (laptop offline); the laptop then skips it. */
  tgSentAt?: number;
}

/** One stream message from node to laptop. */
export interface Envelope {
  protocol: number;
  nodeVersion: string;
  instanceId: string;
  nodeName: string;
  items: OutboxItem[];
  reset?: boolean;
  gap?: { after: number; before: number };
}

/** The role file that marks this machine as a node and lists who may follow it. */
export interface RoleRecord {
  role: "node";
  nodeName: string;
  protocol: number;
  principals: { id: string; name: string; addedAt: number }[];
  /** Nobody sits at this machine's keyboard, so manager prompts are decided at once (absent = true). Set by `nodes attended`. */
  unattended?: boolean;
}

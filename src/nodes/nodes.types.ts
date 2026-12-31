import type { SharedApp } from "../messages/messages.apps.ts";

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
/** Max characters in a report body on the wire and the receive path (older nodes send up to this). */
export const BODY_MAX = 4000;
/** Max characters in the body of a new report; a longer one is cut. */
export const REPORT_BODY_MAX = 800;
/** Shortest gap between two progress reports of one sender, unless the later one is a milestone. */
export const PROGRESS_GAP_MS = 30 * 60_000;
/** The same kind and title within this long is stored once. */
export const REPORT_REPEAT_MS = 600_000;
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
/** Most row ids in one `{"took":[…]}` line (well under LINE_MAX_BYTES); a longer list is cut. */
export const TOOK_MAX = 1000;
/** How far back a new connection repeats `took`, so a line lost with a dropped one is healed before the node's 2 h fallback. */
export const TOOK_REPEAT_MS = 3 * 3_600_000;

/** Report kinds that wake the receiving manager (progress stays quiet). */
export const WAKE_KINDS: readonly string[] = ["ask", "done", "blocker", "alert"];
/** Wake gate: how long the first offer waits so a burst becomes one wake. */
export const BATCH_MS = 60_000;
/** Wake gate: shortest gap between two wakes of one peer. */
export const WAKE_GAP_MS = 120_000;
/** Wake gate: a kind+title already woken within this long is not offered again. */
export const WAKE_DEDUPE_MS = 600_000;
/** Loop guard: automatic turns allowed on one thread before it needs the owner. */
export const THREAD_TURNS = 6;
/** Loop guard: automatic turns allowed per node across all its threads. */
export const NODE_TURNS = 12;
/** Thread and report ids: the shape a node or laptop accepts. */
export const THREAD_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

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
  /** The id of the report that opened the conversation; absent on a report that is not part of one. */
  thread?: string;
  createdAt: number;
  rowid: number;
  /** When the node itself sent this to the owner's Telegram (laptop offline); the laptop then skips it. */
  tgSentAt?: number;
  /**
   * "node": the node sends this milestone to the owner's Telegram itself (telegram.milestone.ts); the laptop never relays it.
   * "central": news the node handed to the principal's Central to bundle (nodes.news.ts).
   */
  tg?: "node" | "central";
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
  /** Messages card link (`LinkFrame`); older laptops ignore both. */
  watch?: boolean;
  badges?: SharedApp[];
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

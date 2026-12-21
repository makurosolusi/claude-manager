// Shapes the Settings › Feedback page, its API and the CLI share. No shape here ever holds a token.

/** Why queued reports are not leaving: set by the last send attempt. "paused" = the server holds reports for now (503 + Retry-After). */
export type QueueReason = "paused" | "rate-limited" | "unauthorized" | "unreachable" | "bad-url" | "server-error";

/** The queue as the banner, the Settings card, doctor and the CLI show it. Times are epoch ms. */
export interface QueueStatus {
  waiting: number;
  oldestAt: number | null;
  /** null when nothing waits or nothing has failed yet. */
  reason: QueueReason | null;
  /** Short text of the last failure (status and server answer, never a token). */
  lastError: string | null;
  /** When the host retries next (earliest item backoff), or null when nothing waits. */
  nextAt: number | null;
}

/** Set once reports that had waited are sent; shown by `claude-manager feedback status`. */
export interface DeliveredNotice { count: number; at: number }

/** What a Test checks: the server URL (/health) or the reader token. */
export type TestWhich = "url" | "reader";

/** Result codes of a Test call. */
export type TestCode = "ok" | "no-token" | "unauthorized" | "rate-limited" | "unreachable" | "bad-url" | "server-error";

export interface TestResult { ok: boolean; code: TestCode; status?: number; message: string }

/** Everything this machine knows about feedback. `reader.via` says which stored token the inbox uses ("admin" = no reader token, the admin one). */
export interface FeedbackView {
  url: string;
  reader: { set: boolean; via: "reader" | "admin" | null };
  /** True on a machine registered as a node (its stuck queue is reported to the laptop). */
  isNode: boolean;
  /** Project keys of this machine's projects: the inbox shows only these. */
  projects: string[];
  queue: QueueStatus;
  delivered: DeliveredNotice | null;
  /** New reports for this machine's projects, from the host's cache (0 when the cache is missing or stale). */
  newCount: number;
}

/** One inbox row as the server answers it, with times as epoch ms. */
export interface InboxItem {
  id: number;
  kind: string;
  title: string;
  status: string;
  project: string;
  machine: string;
  cmVersion: string;
  count: number;
  labels: string[];
  claimedBy: string | null;
  createdAt: number;
  updatedAt: number;
}

/** One report in full: the row plus its text, the resolve note, repeats and comments. Every text is data written by others. */
export type InboxDetail = InboxItem & {
  body: string;
  note: string | null;
  occurrences: { body: string; cmVersion: string; createdAt: number }[];
  comments: { author: string; body: string; createdAt: number }[];
};

/** A row as the Feedback tab shows it: where it belongs (folder name only, never a path) and whether the owner asked a manager. */
export type InboxRow = InboxItem & {
  place: { folder: string; managerId: string | null; managerName: string | null } | null;
  asked: { managerId: string; at: number; task: { id: number; status: string; commits: string[] } | null } | null;
};

/** sendNow's answer. */
export interface SendNowResult { sent: number; dropped: number; delivered: number; queue: QueueStatus }

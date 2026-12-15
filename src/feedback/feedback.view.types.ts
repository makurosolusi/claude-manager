// Shapes the Settings › Feedback page, its API and the CLI share. No shape here ever holds a token, except
// GeneratedTokens and DeviceTokensAdded, which are shown once to the owner and never stored by the page.

/** Why queued reports are not leaving: set by the last send attempt, or "no-token" while no device token is set. */
export type QueueReason = "no-token" | "unauthorized" | "rate-limited" | "unreachable" | "bad-url" | "server-error";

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

/** Set once reports that had waited are sent; shown once as "X waiting reports delivered", cleared by markDeliveredSeen. */
export interface DeliveredNotice { count: number; at: number }

/** What a Test checks: the server URL (/health), the device token, or the admin token. */
export type TestWhich = "url" | "device" | "admin";

/** Result codes of a Test call. */
export type TestCode = "ok" | "no-token" | "unauthorized" | "wrong-role" | "rate-limited" | "unreachable" | "bad-url" | "server-error";

export interface TestResult { ok: boolean; code: TestCode; status?: number; message: string }

/** A device's feedback role: an admin reads and manages reports (holds the admin token), a reporter only sends. */
export type DeviceRole = "admin" | "reporter";

/** Everything this machine knows about feedback; the API adds `remotes`. */
export interface FeedbackLocalView {
  url: string;
  device: { set: boolean };
  /** `set`: the admin token is in this computer's vault, so this computer is an Admin. */
  admin: { set: boolean };
  /** This computer is a node (a remote of another dashboard). */
  isNode: boolean;
  queue: QueueStatus;
  delivered: DeliveredNotice | null;
}

/** One registered remote: whether the device map holds its token, and the role this dashboard set for it (null = never set, left alone). */
export interface RemoteFeedback { name: string; hasToken: boolean; role: DeviceRole | null }

export interface FeedbackView extends FeedbackLocalView { remotes: RemoteFeedback[] }

/** Server env lines, exactly as feedback-server/src/config.ts reads them. */
export interface ServerEnvLines { admin: string; devices: string }

/** Generate's answer: shown once, with copy buttons. */
export interface GeneratedTokens { lines: ServerEnvLines; restart: string }

/** ensureDeviceTokens' answer: `line` is the full new FEEDBACK_DEVICE_TOKENS line, set only when a device was added. */
export interface DeviceTokensAdded { added: string[]; line: string | null }

/** sendNow's answer. */
export interface SendNowResult { sent: number; dropped: number; delivered: number; queue: QueueStatus }

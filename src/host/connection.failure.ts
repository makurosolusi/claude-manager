import type { ConnFailure, ConnSwitchCause } from "../claude/connections.types.ts";
import type { UiEvent } from "./chat.events.ts";

// Real connection failures read from a chat child's events (design: "Health from real errors only"). No message-text
// guessing: only HTTP statuses and the error codes Claude Code itself reports. 5xx, overloaded and network errors are
// left to Claude Code's own retries and never count here.

const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY = 429;
/** Error codes of `api_retry` / `api_error` and of an assistant message's `error`. */
const REJECTED_CODES = new Set(["authentication_failed", "authentication_error", "permission_error", "oauth_token_revoked"]);
const BILLING_CODES = new Set(["billing_error"]);
const RATE_CODES = new Set(["rate_limit", "rate_limit_error"]);

/** A failure with the cause word a history line and a notification carry. */
export interface SeenFailure { failure: ConnFailure; cause: ConnSwitchCause }

/** What the event says about the connection, or null (not a connection failure). `resetsAt` = the latest `rate_limit` reading. */
export function failureOf(ev: UiEvent, resetsAt?: string): SeenFailure | null {
  const status = ev.type === "retry" ? ev.status : undefined;
  const code = (ev.type === "retry" ? ev.error : ev.type === "message" ? ev.error : undefined) ?? "";
  if (status === undefined && !code) return null;
  if (BILLING_CODES.has(code)) return { failure: { kind: "billing" }, cause: "billing" };
  if (status === HTTP_FORBIDDEN) return { failure: { kind: "rejected" }, cause: "403" };
  if (status === HTTP_UNAUTHORIZED || REJECTED_CODES.has(code)) return { failure: { kind: "rejected" }, cause: "401" };
  if (status === HTTP_TOO_MANY || RATE_CODES.has(code)) {
    const retryDelayMs = ev.type === "retry" && ev.delayMs > 0 ? ev.delayMs : undefined;
    return { failure: { kind: "rate_limit", ...(resetsAt ? { resetsAt } : {}), ...(retryDelayMs ? { retryDelayMs } : {}) }, cause: "429" };
  }
  return null;
}

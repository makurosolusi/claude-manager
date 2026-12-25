import type { ConnFailure, ConnSwitchCause } from "../claude/connections.types.ts";
import type { UiEvent } from "./chat.events.ts";

// Real connection failures read from a chat child's events (design: "Health from real errors only"). No message-text
// guessing: only HTTP statuses and the error codes Claude Code itself reports. 5xx, overloaded and network errors are
// left to Claude Code's own retries and never count here.

const HTTP_UNAUTHORIZED = 401;
/** The account behind the token has no balance left; a proxy or provider may send no error code with it. */
const HTTP_PAYMENT = 402;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY = 429;
/** Error codes of `api_retry` / `api_error` and of an assistant message's `error`. */
const REJECTED_CODES = new Set(["authentication_failed", "authentication_error", "permission_error", "oauth_token_revoked"]);
const BILLING_CODES = new Set(["billing_error"]);
const RATE_CODES = new Set(["rate_limit", "rate_limit_error"]);

/** HTTP statuses that say the connection refused the request (the ones `failureOf` acts on). */
export const REFUSED_STATUSES: ReadonlySet<number> = new Set([HTTP_UNAUTHORIZED, HTTP_PAYMENT, HTTP_FORBIDDEN, HTTP_TOO_MANY]);

/** Claude Code's own retries of a 429 on the same connection (with its backoff) that never mark it: transient first. */
export const RATE_RETRIES_BEFORE_MARK = 1;
/** A retry Claude Code waits longer for than this (a quota's retry-after) is no short backoff: acted on at once. */
export const RATE_SHORT_WAIT_MS = 60_000;

/**
 * 401/403s on one entry whose check still went through (the ping's default model works, the chat's model is refused)
 * before the entry is marked rejected anyway, so a chat never loops on it unseen.
 */
export const AUTH_OK_BEFORE_MARK = 2;
/** Transient spells (a 5xx or overloaded turn whose one resend on the same connection failed too) before the entry is marked. */
export const SERVER_FAILS_BEFORE_MARK = 2;
/** Transient turn classes that say nothing about the connection's server or token: they move a chat but never mark. */
export const NETWORK_CLASSES: ReadonlySet<string> = new Set(["network", "timeout"]);

/** A failure with the cause word a history line and a notification carry. */
export interface SeenFailure { failure: ConnFailure; cause: ConnSwitchCause }

/** What the event says about the connection, or null (not a connection failure). `resetsAt` = the latest `rate_limit` reading. */
export function failureOf(ev: UiEvent, resetsAt?: string): SeenFailure | null {
  if (ev.type !== "retry" && ev.type !== "message") return null;
  const { status, error: code = "" } = ev;
  if (status === undefined && !code) return null;
  if (status === HTTP_PAYMENT || BILLING_CODES.has(code)) return { failure: { kind: "billing" }, cause: "billing" };
  if (status === HTTP_FORBIDDEN) return { failure: { kind: "rejected" }, cause: "403" };
  if (status === HTTP_UNAUTHORIZED || REJECTED_CODES.has(code)) return { failure: { kind: "rejected" }, cause: "401" };
  if (status === HTTP_TOO_MANY || RATE_CODES.has(code)) {
    const retryDelayMs = ev.type === "retry" && ev.delayMs > 0 ? ev.delayMs : undefined;
    return { failure: { kind: "rate_limit", ...(resetsAt ? { resetsAt } : {}), ...(retryDelayMs ? { retryDelayMs } : {}) }, cause: "429" };
  }
  return null;
}

/** True while a 429 is still within Claude Code's first short retries on the same connection: not a failure to act on yet. */
export const retryingSameConnection = (ev: UiEvent, seen: SeenFailure): boolean =>
  seen.failure.kind === "rate_limit" && ev.type === "retry" && ev.attempt <= RATE_RETRIES_BEFORE_MARK && !(ev.delayMs > RATE_SHORT_WAIT_MS);

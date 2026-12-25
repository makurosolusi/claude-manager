import type { ConnFailure, ConnQuota, ConnSwitchCause, ConnSwitchEvent } from "../claude/connections.types.ts";
import type { UiEvent } from "./chat.events.ts";

// Real connection failures read from a chat child's events (design: "Health from real errors only"). No message-text
// guessing: only HTTP statuses, the error codes Claude Code itself reports, and the numbers of one exact quota refusal
// in an error message Claude Code wrote itself. 5xx, overloaded and network errors are left to Claude Code's own retries.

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

/**
 * The longest a chat stays on a connection that limits requests while Claude Code retries: the time since the turn's
 * first 429 retry plus the delay the next one announces (`retry_delay_ms`). One announced delay longer than this is
 * quota evidence by itself.
 */
export const RATE_STAY_MAX_MS = 60_000;
/** The waits before the host sends a refused turn again on the same connection; after the last one the chat moves. */
export const RATE_RESEND_WAITS_MS = [15_000, 30_000, 60_000] as const;
const RATE_RESEND_JITTER = 0.2;
/** A quota with less than this share of its limit left counts as used up. */
const QUOTA_EMPTY_SHARE = 0.05;
const QUOTA_RE = /Token quota exceeded \(used: (\d+), in-flight: (\d+), limit: (\d+)\)\. Resets in (-?\d+)s\b/;

/**
 * 401/403s on one entry whose check still went through (the ping's default model works, the chat's model is refused)
 * before the entry is marked rejected anyway, so a chat never loops on it unseen.
 */
export const AUTH_OK_BEFORE_MARK = 2;
/** Transient spells (a 5xx or overloaded turn whose one resend on the same connection failed too) before the entry is marked. */
export const SERVER_FAILS_BEFORE_MARK = 2;
/** Transient turn classes that say nothing about the connection's server or token: they move a chat but never mark. */
export const NETWORK_CLASSES: ReadonlySet<string> = new Set(["network", "timeout"]);

/** What a notice may say about a 429: how much of the quota is used (and its reset), or only that requests are limited. */
export type LimitNote = Pick<ConnSwitchEvent, "busy" | "usedPct"> & { resetsAt?: string };

/** A failure with the cause word a history line and a notification carry. */
export interface SeenFailure { failure: ConnFailure; cause: ConnSwitchCause; limit?: LimitNote }

/** What the event says about the connection, or null (not a connection failure). `resetsAt` = a reading that says the limit was reached. */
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

/**
 * The numbers of a proxy's quota refusal, only from an error message Claude Code wrote itself (never model text).
 * `resetsAt` is null when the text gives no time ahead.
 */
export function quotaOf(ev: UiEvent, now: number): ConnQuota | null {
  if (ev.type !== "message" || !ev.error || ev.model) return null;
  const m = QUOTA_RE.exec(ev.text);
  if (!m) return null;
  const [used, inFlight, limit, secs] = m.slice(1).map(Number) as [number, number, number, number];
  if (limit <= 0) return null;
  const resetsAt = secs > 0 ? new Date(now + secs * 1000).toISOString() : null;
  return { used, inFlight, limit, resetsAt, at: new Date(now).toISOString() };
}

export type LimitAction = "move" | "resend" | "stay";
export interface LimitDecision { action: LimitAction; seen: SeenFailure; quota: ConnQuota | null; delayMs: number; attempt: number }

/** What the failover remembers to judge a 429: rejected readings per connection, and each chat's running spell. */
export class RateLimits {
  /** Reset time per connection id, from a `rate_limit` reading that says the limit was reached. */
  private readonly resets = new Map<string, { window: string; resetsAt: string }>();
  /** When the running turn's first 429 retry came, per manager. */
  private readonly retrying = new Map<string, number>();
  /** Turns sent again since the manager's last good one. */
  private readonly resends = new Map<string, number>();
  /** Managers whose running turn is already to be sent again: its further error messages count no second time. */
  private readonly asked = new Set<string>();

  reading(connId: string, ev: Extract<UiEvent, { type: "rate_limit" }>): void {
    if (ev.rejected && ev.resetsAt) this.resets.set(connId, { window: ev.window, resetsAt: ev.resetsAt });
    else if (this.resets.get(connId)?.window === ev.window) this.resets.delete(connId);
  }

  resetOf(connId: string): string | undefined {
    return this.resets.get(connId)?.resetsAt;
  }

  /** A reading is used once: a later 429 on this connection needs a fresh one. */
  forget(connId: string): void {
    this.resets.delete(connId);
  }

  /** A line of the chat's own that shows a request got through ends the spell of short retries. A helper's line is a `worker` event, never one of these. */
  progressed(id: string, ev: UiEvent): void {
    if ((ev.type === "message" && !ev.error) || (ev.type === "tool_result" && !ev.isError)) this.retrying.delete(id);
  }

  turnEnded(id: string, ok: boolean): void {
    this.retrying.delete(id);
    this.asked.delete(id);
    if (ok) this.resends.delete(id);
  }

  /** The chat leaves its connection: the next one starts fresh. */
  moved(id: string): void {
    this.retrying.delete(id);
    this.resends.delete(id);
    this.asked.delete(id);
  }

  /**
   * Stay (Claude Code retries by itself), send the turn again here after a wait, or move. `seen` is `failureOf`'s
   * answer for `ev`; the returned one carries what the mark and the notice may say.
   */
  decide(id: string, ev: UiEvent, seen: SeenFailure, now: number, random: () => number = Math.random): LimitDecision {
    const rate = seen.failure as Extract<ConnFailure, { kind: "rate_limit" }>;
    const quota = quotaOf(ev, now);
    const attempt = ev.type === "retry" ? ev.attempt : this.resends.get(id) ?? 0;
    const out = (action: LimitAction, failure: ConnFailure, limit: LimitNote | undefined, delayMs = 0): LimitDecision =>
      ({ action, seen: { ...seen, failure, ...(limit ? { limit } : {}) }, quota, delayMs, attempt });
    const busy: LimitNote = { busy: true };
    const delay = ev.type === "retry" ? ev.delayMs : 0;
    if (quota) {
      if (quota.limit - quota.used < quota.limit * QUOTA_EMPTY_SHARE) {
        const reset = quota.resetsAt ? { resetsAt: quota.resetsAt } : {};
        return out("move", { kind: "rate_limit", ...reset, ...(quota.resetsAt ? { quota: true } : {}) }, { usedPct: Math.floor((quota.used / quota.limit) * 100), ...reset });
      }
      return this.resend(id, out, random);
    }
    if (rate.resetsAt || delay > RATE_STAY_MAX_MS) return out("move", rate, undefined);
    if (ev.type === "retry") {
      const first = (ev.attempt > 1 ? this.retrying.get(id) : undefined) ?? now; // attempt 1 is a new API call
      this.retrying.set(id, first);
      return now - first + delay > RATE_STAY_MAX_MS ? out("move", rate, busy) : out("stay", rate, busy, delay);
    }
    return this.retrying.has(id) ? out("move", rate, busy) : this.resend(id, out, random);
  }

  private resend(id: string, out: (action: LimitAction, failure: ConnFailure, limit: LimitNote, delayMs?: number) => LimitDecision, random: () => number): LimitDecision {
    const n = this.resends.get(id) ?? 0;
    const wait = RATE_RESEND_WAITS_MS[n];
    const failure: ConnFailure = { kind: "rate_limit" };
    if (this.asked.has(id)) return out("stay", failure, { busy: true });
    if (wait === undefined) return out("move", failure, { busy: true });
    this.resends.set(id, n + 1);
    this.asked.add(id);
    return out("resend", failure, { busy: true }, Math.round(wait * (1 + random() * RATE_RESEND_JITTER)));
  }
}

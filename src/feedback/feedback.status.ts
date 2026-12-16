import { existsSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { assertUrlUsable, feedbackUrl } from "./feedback.config.ts";
import { countPending, getMeta, META, openOutbox, outboxPath, queueTimes, setMeta } from "./feedback.db.ts";
import { knownProjectKeys } from "./feedback.projects.ts";
import { flush } from "./feedback.send.ts";
import { readInboxToken } from "./feedback.tokens.ts";
import { SEND_TIMEOUT_MS } from "./feedback.types.ts";
import type { DeliveredNotice, FeedbackView, QueueStatus, SendNowResult, TestCode, TestResult, TestWhich } from "./feedback.view.types.ts";
import { readRole } from "../nodes/nodes.role.ts";

// Queue status, Send now, the delivered notice and the Test calls. Nothing here returns or logs a token.

const EMPTY: QueueStatus = { waiting: 0, oldestAt: null, reason: null, lastError: null, nextAt: null };

/** Runs `fn` on the queue database; `fallback` when no queue file exists yet (nothing was ever queued). */
function withOutbox<T>(fn: (db: ReturnType<typeof openOutbox>) => T, fallback: T): T {
  if (!existsSync(outboxPath())) return fallback;
  const db = openOutbox();
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Reasons a queue can show; an older build stored "no-token" too, which no longer exists and reads as none. */
const REASONS: readonly string[] = ["paused", "rate-limited", "unauthorized", "unreachable", "bad-url", "server-error"];

/** The queue now. */
export function queueStatus(): QueueStatus {
  return withOutbox((db) => {
    const waiting = countPending(db);
    if (!waiting) return EMPTY;
    const { oldestAt, nextAt } = queueTimes(db);
    const stored = getMeta<string>(db, META.reason);
    return { waiting, oldestAt, nextAt, reason: stored && REASONS.includes(stored) ? (stored as QueueStatus["reason"]) : null, lastError: getMeta<string>(db, META.lastError) };
  }, EMPTY);
}

/** The unseen "X waiting reports delivered" notice, or null. */
export const readDelivered = (): DeliveredNotice | null => withOutbox((db) => getMeta<DeliveredNotice>(db, META.delivered), null);

/** Clears the delivered notice once the owner has seen it. */
export const markDeliveredSeen = (): void => withOutbox((db) => setMeta(db, META.delivered, null), undefined);

/** "3 waiting reports delivered" (singular for 1). */
export const deliveredText = (n: number): string => `${n} waiting report${n === 1 ? "" : "s"} delivered`;

/** Sends every queued report now, ignoring backoff. */
export async function sendNow(): Promise<SendNowResult> {
  let r = { sent: 0, dropped: 0, delivered: 0 };
  if (existsSync(outboxPath())) {
    const db = openOutbox();
    try {
      r = await flush(db, { force: true }); // awaited inside try: the database stays open for the whole flush
    } finally {
      db.close();
    }
  }
  return { sent: r.sent, dropped: r.dropped, delivered: r.delivered, queue: queueStatus() };
}

/** Everything the Settings page shows about this machine. */
export async function localView(): Promise<FeedbackView> {
  const inbox = await readInboxToken();
  return {
    url: feedbackUrl(await loadConfig()),
    reader: { set: inbox?.via === "reader", via: inbox?.via ?? null },
    isNode: readRole() !== null,
    projects: knownProjectKeys(),
    queue: queueStatus(),
    delivered: readDelivered(),
  };
}

const MESSAGES: Record<TestCode, string> = {
  ok: "works",
  "no-token": "no token is set",
  unauthorized: "the server does not know this reader token (401): ask the server's owner for a reader token",
  "rate-limited": "rate limited (429): wait and try again",
  unreachable: "cannot reach the server",
  "bad-url": "the server URL is not usable",
  "server-error": "the server answered with an error",
};

const result = (code: TestCode, status?: number, detail?: string): TestResult =>
  ({ ok: code === "ok", code, ...(status ? { status } : {}), message: detail ? `${MESSAGES[code]}: ${detail}` : MESSAGES[code] });

/** Maps a Test answer to its code. */
function codeOf(status: number): TestCode {
  if (status >= 200 && status < 300) return "ok";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 429) return "rate-limited";
  return "server-error";
}

/**
 * Tests the server without storing anything: `url` GETs /health; `reader` GETs /v1/me with the token (read-only). Uses
 * `token` (a value not saved yet), else the stored reader token, else the admin token the inbox falls back to.
 */
export async function testFeedback(which: TestWhich, opts: { url?: string; token?: string } = {}): Promise<TestResult> {
  const url = (opts.url ?? feedbackUrl(await loadConfig())).replace(/\/+$/, "");
  try {
    assertUrlUsable(url);
  } catch (err) {
    if (err instanceof CliError) return result("bad-url", undefined, err.message);
    throw new Error(`feedback test ${which}: checking the URL failed: ${(err as Error).message}`);
  }
  const token = which === "url" ? null : (opts.token?.trim() || (await readInboxToken())?.token);
  if (which === "reader" && !token) return result("no-token");
  const req: [string, RequestInit] = which === "url" ? [`${url}/health`, { method: "GET" }] : [`${url}/v1/me`, { method: "GET", headers: { authorization: `Bearer ${token}` } }];
  let res: Response;
  try {
    res = await fetch(req[0], { ...req[1], redirect: "manual", signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
  } catch (err) {
    return result("unreachable", undefined, (err as Error).name === "TimeoutError" ? "timed out" : (err as Error).message);
  }
  return result(codeOf(res.status), res.status);
}

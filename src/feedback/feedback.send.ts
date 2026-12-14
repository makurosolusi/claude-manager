import type { Database } from "bun:sqlite";
import pkg from "../../package.json" with { type: "json" };
import { loadConfig } from "../config/config.store.ts";
import { projectRootOf } from "../host/pins.ts";
import { countPending, enqueue, fail, openOutbox, pending, recordOutcome, remove } from "./feedback.db.ts";
import { assertUrlUsable, feedbackUrl } from "./feedback.config.ts";
import { knownProjectNames } from "./feedback.projects.ts";
import { fingerprint, redactFeedback } from "./feedback.redact.ts";
import { DEVICE_TOKEN_NAME, FEEDBACK_KINDS, SEND_TIMEOUT_MS, TOKEN_HINT, type FeedbackKind } from "./feedback.types.ts";
import { readableVaultValues, readVaultValue } from "./feedback.vault.ts";
import type { QueueReason } from "./feedback.view.types.ts";
import { CliError } from "../cli.error.ts";

/** Statuses where retrying cannot help, so the item is dropped: the server refused its content. */
const PERMANENT = new Set([400, 413, 422]);
const SECOND_MS = 1000;

export interface FlushResult { sent: number; dropped: number; pending: number; noToken: boolean; delivered: number }

/** Why one POST failed: the reason the queue shows, a short text, and the server's Retry-After (ms) on a 429. */
export interface SendFailure { reason: QueueReason; error: string; retryAfterMs: number }

/** Retry-After as seconds or an HTTP date, in ms from `now`; 0 when absent or unreadable. */
function retryAfterMs(header: string | null, now: number): number {
  if (!header) return 0;
  const secs = Number(header);
  if (Number.isFinite(secs)) return Math.max(0, secs * SECOND_MS);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
}

/** Maps a failed answer to the queue's reason. */
export function failureOf(status: number, headers: Headers, now: number): SendFailure {
  if (status === 401) return { reason: "unauthorized", error: "server answered 401: the device token is not known to the server", retryAfterMs: 0 };
  if (status === 403) return { reason: "unauthorized", error: "server answered 403: the token is not a device token", retryAfterMs: 0 };
  if (status === 429) {
    const wait = retryAfterMs(headers.get("retry-after"), now);
    return { reason: "rate-limited", error: `server answered 429: rate limited${wait ? `, retry after ${Math.ceil(wait / SECOND_MS)} s` : ""}`, retryAfterMs: wait };
  }
  return { reason: "server-error", error: `server answered ${status}`, retryAfterMs: 0 };
}

/** POSTs one item. Resolves to "ok", "drop" (the server refused it for good) or a failure (keep it). */
async function post(url: string, token: string, it: { id: string; kind: string; title: string; body: string; fingerprint: string }, now: number): Promise<"ok" | "drop" | SendFailure> {
  try {
    assertUrlUsable(url);
  } catch (err) {
    // A URL that is not https, not a URL, or not loopback under test: no network was tried, so the fix is the address.
    if (err instanceof CliError) return { reason: "bad-url", error: err.message, retryAfterMs: 0 };
    throw new Error(`feedback send: checking the URL failed: ${(err as Error).message}`);
  }
  try {
    const res = await fetch(`${url}/v1/feedback`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ clientId: it.id, kind: it.kind, title: it.title, body: it.body, fingerprint: it.fingerprint, cmVersion: pkg.version, os: `${process.platform}-${process.arch}` }),
      redirect: "manual", // a redirect would carry the token to another host
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (res.ok) return "ok";
    return PERMANENT.has(res.status) ? "drop" : failureOf(res.status, res.headers, now);
  } catch (err) {
    return { reason: "unreachable", error: `cannot reach the server: ${(err as Error).name === "TimeoutError" ? "timed out" : (err as Error).message}`, retryAfterMs: 0 };
  }
}

/**
 * Sends the queued items, oldest first. `force` ignores backoff (a `feedback` call); the host passes false. Stops at the
 * first failure so a dead server costs one timeout, not one per item. Without a device token nothing is sent. Records why
 * the queue is stuck in `meta`, and, when reports that had waited go out (`fresh` = the item just written, not counted),
 * the "X waiting reports delivered" notice.
 */
export async function flush(db: Database, opts: { force: boolean; now?: number; url?: string; token?: string | null; fresh?: string }): Promise<FlushResult> {
  const now = opts.now ?? Date.now();
  const token = opts.token === undefined ? await readVaultValue(DEVICE_TOKEN_NAME) : opts.token;
  const res: FlushResult = { sent: 0, dropped: 0, pending: 0, noToken: token === null, delivered: 0 };
  let failure: SendFailure | null = token === null ? { reason: "no-token", error: `no device token: ${TOKEN_HINT}`, retryAfterMs: 0 } : null;
  if (token !== null) {
    const url = opts.url ?? feedbackUrl(await loadConfig());
    for (const it of pending(db, now, !opts.force)) {
      const r = await post(url, token, it, now);
      if (r === "ok") {
        res.sent++;
        if (it.id !== opts.fresh) res.delivered++;
      } else if (r === "drop") res.dropped++;
      else {
        fail(db, it, r.error, now, r.retryAfterMs);
        failure = r;
        break;
      }
      remove(db, it.id);
    }
  }
  res.pending = countPending(db);
  recordOutcome(db, res, failure, now);
  return res;
}

export interface SendInput { kind: string; title: string; body?: string; project?: string }
export interface SendResult extends FlushResult { id: string; hint?: string }

/** Redacts, queues, then flushes: the item is on disk before any network call, so nothing is lost when the server is down. */
export async function sendFeedback(input: SendInput): Promise<SendResult> {
  if (!(FEEDBACK_KINDS as readonly string[]).includes(input.kind)) throw new CliError(`unknown feedback kind "${String(input.kind).slice(0, 40)}"; expected one of ${FEEDBACK_KINDS.join(", ")}`);
  const kind = input.kind as FeedbackKind;
  const secrets = await readableVaultValues();
  const clean = redactFeedback(input.title ?? "", input.body ?? "", { secrets, project: projectRootOf(input.project ?? process.cwd()), names: knownProjectNames() });
  if (!clean.title) throw new CliError("feedback title is required");
  const db = openOutbox();
  try {
    const id = enqueue(db, { kind, title: clean.title, body: clean.body, fingerprint: fingerprint(kind, clean.title) });
    const r = await flush(db, { force: true, fresh: id });
    return { ...r, id, ...(r.noToken ? { hint: TOKEN_HINT } : {}) };
  } finally {
    db.close();
  }
}

import { existsSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { assertUrlUsable, feedbackUrl } from "./feedback.config.ts";
import { isClaudeManagerProject } from "./feedback.context.ts";
import { countPending, getMeta, META, openOutbox, outboxPath, queueTimes, setMeta } from "./feedback.db.ts";
import { knownProjectCwds } from "./feedback.projects.ts";
import { flush } from "./feedback.send.ts";
import { tokenVaultName } from "./feedback.tokens.ts";
import { DEVICE_TOKEN_NAME, ADMIN_TOKEN_NAME, SEND_TIMEOUT_MS } from "./feedback.types.ts";
import { readVaultValue } from "./feedback.vault.ts";
import type { DeliveredNotice, FeedbackLocalView, QueueReason, QueueStatus, SendNowResult, TestCode, TestResult, TestWhich } from "./feedback.view.types.ts";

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

/** The queue now. `hasToken` (read once by the caller) makes the reason "no-token" while items wait and no token is set. */
export function queueStatus(hasToken: boolean): QueueStatus {
  return withOutbox((db) => {
    const waiting = countPending(db);
    if (!waiting) return EMPTY;
    const { oldestAt, nextAt } = queueTimes(db);
    const stored = getMeta<QueueReason>(db, META.reason);
    return { waiting, oldestAt, nextAt, reason: hasToken ? (stored === "no-token" ? null : stored) : "no-token", lastError: getMeta<string>(db, META.lastError) };
  }, EMPTY);
}

/** The queue, reading whether a device token is set. */
export const readQueueStatus = async (): Promise<QueueStatus> => queueStatus((await readVaultValue(DEVICE_TOKEN_NAME)) !== null);

/** The unseen "X waiting reports delivered" notice, or null. */
export const readDelivered = (): DeliveredNotice | null => withOutbox((db) => getMeta<DeliveredNotice>(db, META.delivered), null);

/** Clears the delivered notice once the owner has seen it. */
export const markDeliveredSeen = (): void => withOutbox((db) => setMeta(db, META.delivered, null), undefined);

/** "3 waiting reports delivered" (singular for 1). */
export const deliveredText = (n: number): string => `${n} waiting report${n === 1 ? "" : "s"} delivered`;

/** Sends every queued report now, ignoring backoff. */
export async function sendNow(): Promise<SendNowResult> {
  const token = await readVaultValue(DEVICE_TOKEN_NAME);
  let r = { sent: 0, dropped: 0, delivered: 0 };
  if (existsSync(outboxPath())) {
    const db = openOutbox();
    try {
      r = await flush(db, { force: true, token }); // awaited inside try: the database stays open for the whole flush
    } finally {
      db.close();
    }
  }
  return { sent: r.sent, dropped: r.dropped, delivered: r.delivered, queue: queueStatus(token !== null) };
}

/** True when the admin field belongs on this machine: it develops claude-manager, or an admin token is already set. */
export function adminRelevant(adminSet: boolean): boolean {
  if (adminSet) return true;
  return knownProjectCwds().some((cwd) => {
    try {
      return existsSync(cwd) && isClaudeManagerProject(cwd);
    } catch {
      return false; // an unreadable package.json there: that project cannot be the claude-manager repo for this purpose
    }
  });
}

/** Everything the Settings page shows about this machine (group B adds the remotes). */
export async function localView(): Promise<FeedbackLocalView> {
  const [device, admin] = await Promise.all([readVaultValue(DEVICE_TOKEN_NAME), readVaultValue(ADMIN_TOKEN_NAME)]);
  return {
    url: feedbackUrl(await loadConfig()),
    device: { set: device !== null },
    admin: { set: admin !== null, relevant: adminRelevant(admin !== null) },
    queue: queueStatus(device !== null),
    delivered: readDelivered(),
  };
}

const MESSAGES: Record<TestCode, string> = {
  ok: "works",
  "no-token": "no token is set",
  unauthorized: "the server does not know this token (401): put the token in the server env and restart it",
  "wrong-role": "this token has the wrong role (403): a device token was used as admin, or the reverse",
  "rate-limited": "rate limited (429): wait and try again",
  unreachable: "cannot reach the server",
  "bad-url": "the server URL is not usable",
  "server-error": "the server answered with an error",
};

const result = (code: TestCode, status?: number, detail?: string): TestResult =>
  ({ ok: code === "ok", code, ...(status ? { status } : {}), message: detail ? `${MESSAGES[code]}: ${detail}` : MESSAGES[code] });

/** Maps a Test answer: for the device check POST `{}` a 400 means the token was accepted (the body is checked after it). */
function codeOf(status: number, okStatus: number): TestCode {
  if (status === okStatus) return "ok";
  if (status === 401) return "unauthorized";
  if (status === 403) return "wrong-role";
  if (status === 429) return "rate-limited";
  return "server-error";
}

/**
 * Tests the server without storing anything: `url` GETs /health; `device` POSTs `{}` (400 = token accepted, the empty body
 * is refused, nothing stored); `admin` GETs one item. Uses the vault token, or `token` (a value not saved yet).
 */
export async function testFeedback(which: TestWhich, opts: { url?: string; token?: string } = {}): Promise<TestResult> {
  const url = (opts.url ?? feedbackUrl(await loadConfig())).replace(/\/+$/, "");
  try {
    assertUrlUsable(url);
  } catch (err) {
    if (err instanceof CliError) return result("bad-url", undefined, err.message);
    throw new Error(`feedback test ${which}: checking the URL failed: ${(err as Error).message}`);
  }
  const token = which === "url" ? null : (opts.token?.trim() || (await readVaultValue(tokenVaultName(which))));
  if (which !== "url" && !token) return result("no-token");
  const auth: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const req: [string, RequestInit, number] =
    which === "url" ? [`${url}/health`, { method: "GET" }, 200]
      : which === "device" ? [`${url}/v1/feedback`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: "{}" }, 400]
        : [`${url}/v1/feedback?limit=1`, { method: "GET", headers: auth }, 200];
  let res: Response;
  try {
    res = await fetch(req[0], { ...req[1], redirect: "manual", signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
  } catch (err) {
    return result("unreachable", undefined, (err as Error).name === "TimeoutError" ? "timed out" : (err as Error).message);
  }
  const code = which === "url" ? (res.ok ? "ok" : "server-error") : codeOf(res.status, req[2]);
  return result(code, res.status);
}

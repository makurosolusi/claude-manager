import type { Database } from "bun:sqlite";
import pkg from "../../package.json" with { type: "json" };
import { loadConfig } from "../config/config.store.ts";
import { projectRootOf } from "../host/pins.ts";
import { countPending, enqueue, fail, openOutbox, pending, remove } from "./feedback.db.ts";
import { assertUrlUsable, feedbackUrl } from "./feedback.config.ts";
import { knownProjectNames } from "./feedback.projects.ts";
import { fingerprint, redactFeedback } from "./feedback.redact.ts";
import { DEVICE_TOKEN_NAME, FEEDBACK_KINDS, SEND_TIMEOUT_MS, TOKEN_HINT, type FeedbackKind } from "./feedback.types.ts";
import { readableVaultValues, readVaultValue } from "./feedback.vault.ts";
import { CliError } from "../cli.error.ts";

/** Statuses where retrying cannot help, so the item is dropped: the server refused its content. */
const PERMANENT = new Set([400, 413, 422]);

export interface FlushResult { sent: number; dropped: number; pending: number; noToken: boolean }

/** POSTs one item. Resolves to "ok", "drop" (the server refused it for good) or an error text (keep it). */
async function post(url: string, token: string, it: { id: string; kind: string; title: string; body: string; fingerprint: string }): Promise<"ok" | "drop" | string> {
  try {
    assertUrlUsable(url);
    const res = await fetch(`${url}/v1/feedback`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ clientId: it.id, kind: it.kind, title: it.title, body: it.body, fingerprint: it.fingerprint, cmVersion: pkg.version, os: `${process.platform}-${process.arch}` }),
      redirect: "manual", // a redirect would carry the token to another host
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (res.ok) return "ok";
    return PERMANENT.has(res.status) ? "drop" : `server answered ${res.status}`;
  } catch (err) {
    return `cannot reach the server: ${(err as Error).name === "TimeoutError" ? "timed out" : (err as Error).message}`;
  }
}

/**
 * Sends the queued items, oldest first. `force` ignores backoff (a `feedback` call); the host passes false. Stops at the
 * first network failure so a dead server costs one timeout, not one per item. Without a device token nothing is sent.
 */
export async function flush(db: Database, opts: { force: boolean; now?: number; url?: string; token?: string | null }): Promise<FlushResult> {
  const now = opts.now ?? Date.now();
  const token = opts.token === undefined ? await readVaultValue(DEVICE_TOKEN_NAME) : opts.token;
  const res: FlushResult = { sent: 0, dropped: 0, pending: 0, noToken: token === null };
  if (token !== null) {
    const url = opts.url ?? feedbackUrl(await loadConfig());
    for (const it of pending(db, now, !opts.force)) {
      const r = await post(url, token, it);
      if (r === "ok") res.sent++;
      else if (r === "drop") res.dropped++;
      else {
        fail(db, it, r, now);
        break;
      }
      remove(db, it.id);
    }
  }
  res.pending = countPending(db);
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
    const r = await flush(db, { force: true });
    return { ...r, id, ...(r.noToken ? { hint: TOKEN_HINT } : {}) };
  } finally {
    db.close();
  }
}

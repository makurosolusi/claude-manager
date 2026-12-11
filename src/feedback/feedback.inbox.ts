import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { assertUrlUsable, feedbackUrl } from "./feedback.config.ts";
import { ADMIN_HINT, ADMIN_TOKEN_NAME, cachePath, FEEDBACK_STATUSES, SEND_TIMEOUT_MS } from "./feedback.types.ts";
import { readVaultValue } from "./feedback.vault.ts";

export interface InboxItem { id: string; kind: string; title: string; body?: string; status: string; count: number; device?: string; createdAt?: string | number }

/** Calls the server as admin. Errors name the operation and the status, never the token. */
async function admin(method: string, path: string, body?: unknown): Promise<unknown> {
  const token = await readVaultValue(ADMIN_TOKEN_NAME);
  if (!token) throw new CliError(`no admin token: ${ADMIN_HINT}`, 1, "conflict");
  const url = feedbackUrl(await loadConfig());
  let res: Response;
  try {
    assertUrlUsable(url);
    res = await fetch(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "manual", // a redirect would carry the token to another host
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch (err) {
    throw new CliError(`feedback ${method} ${path.split("?")[0]}: cannot reach ${url}: ${(err as Error).message}`, 1, "server");
  }
  if (!res.ok) throw new CliError(`feedback ${method} ${path.split("?")[0]}: server answered ${res.status}`, 1, "server");
  return res.json();
}

/** Items newest first, optionally of one status. Accepts a bare array or `{ items }`. */
export async function fetchInbox(status?: string, limit = 50): Promise<InboxItem[]> {
  if (status && !(FEEDBACK_STATUSES as readonly string[]).includes(status)) throw new CliError(`unknown status "${status}"; expected one of ${FEEDBACK_STATUSES.join(", ")}`);
  const q = new URLSearchParams({ ...(status ? { status } : {}), limit: String(limit) });
  const data = (await admin("GET", `/v1/feedback?${q}`)) as InboxItem[] | { items: InboxItem[] };
  return Array.isArray(data) ? data : data.items ?? [];
}

/** Sets an item's status (and an optional note). */
export async function triage(id: string, status: string, note?: string): Promise<unknown> {
  if (!(FEEDBACK_STATUSES as readonly string[]).includes(status)) throw new CliError(`unknown status "${status}"; expected one of ${FEEDBACK_STATUSES.join(", ")}`);
  return admin("PATCH", `/v1/feedback/${encodeURIComponent(id)}`, { status, ...(note ? { note } : {}) });
}

/** Writes the small count file the session-start hook reads; the host calls this, the hook never touches the network. */
export async function refreshNewCache(): Promise<void> {
  const items = await fetchInbox("new", 20);
  const path = cachePath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ at: Date.now(), count: items.length, titles: items.slice(0, 3).map((i) => i.title) }), { mode: 0o600 });
  renameSync(tmp, path);
}

import type { ApiError } from "../../server/dashboard.types.ts";
import type { SessionInfo } from "../../server/agents.types.ts";
import { noteWrite, whenFresh } from "./api.store.ts";
import { confirmPendingBind } from "./bind.confirm.ts";

/** A failed write: carries method, path, HTTP status and the server's `error` message. */
export class ApiWriteError extends Error {
  constructor(readonly method: string, readonly path: string, readonly status: number, readonly serverMessage: string, /** The server's machine `code`, when it sends one. */ readonly code?: string) {
    super(`${method} ${path} failed (${status}): ${serverMessage}`);
    this.name = "ApiWriteError";
  }
}

/** The dashboard refused `GET /api/session`. The message is a sentence a person can read; `status` 401/403 means this browser is not paired. */
export class PairingError extends Error {
  constructor(readonly status: number) {
    super(status === 401 || status === 403 ? "This device is not paired with this dashboard" : `The dashboard did not answer (${status})`);
    this.name = "PairingError";
  }
}

/** Whether `e` is the refusal of an unpaired browser (a PairingError with 401 or 403). */
export const isUnpaired = (e: unknown): boolean => e instanceof PairingError && (e.status === 401 || e.status === 403);

let session: SessionInfo | null = null;

let loading: Promise<SessionInfo> | null = null;

/** Fetches `GET /api/session` and caches it for later writes; callers at the same time share one request. */
export function loadSession(): Promise<SessionInfo> {
  if (loading) return loading;
  const request = fetchSession().finally(() => {
    if (loading === request) loading = null;
  });
  return (loading = request);
}

async function fetchSession(): Promise<SessionInfo> {
  const res = await fetch("/api/session", { cache: "no-store" });
  if (!res.ok) throw new PairingError(res.status);
  session = (await res.json()) as SessionInfo;
  if (session.pendingBind) void confirmPendingBind(session); // this page opened the address an "Apply now" is waiting on
  return session;
}

/** Cached session, or null before `loadSession` has resolved. */
export const getSession = (): SessionInfo | null => session;

/** Test hook: drops the cached session. */
export const resetSession = (): void => { session = null; loading = null; };

/** How long a write waits for data shown from an earlier visit to be read again, so he acts on what is true now. */
export const WRITE_WAIT_MS = 3_000;

/** Runs the request of a write and tells the store unless the server surely refused it: success, 5xx and no answer may all have changed something. */
export async function writeRequest(request: () => Promise<Response>): Promise<Response> {
  let refused = false;
  try {
    const res = await request();
    refused = !res.ok && res.status < 500;
    return res;
  } finally {
    if (!refused) noteWrite();
  }
}

const send = (method: string, path: string, body: unknown, etag: string, token: string | null, keepalive: boolean) =>
  fetch(path, {
    method,
    ...(keepalive ? { keepalive } : {}),
    headers: { "If-Match": etag, ...(token ? { "X-CM-Token": token } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** Sends a guarded write; on 403 "invalid token" re-fetches the session once and retries once. Non-2xx throws ApiWriteError.
 *  `keepalive`: the last word of a closing page, so it is sent at once and outlives the page. */
export async function sendJson<T>(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body: unknown | undefined, etag: string, { keepalive = false } = {}): Promise<T> {
  if (!keepalive) await whenFresh(WRITE_WAIT_MS);
  const run = async () => {
    try {
      const { token } = session ?? (await loadSession());
      return await writeRequest(() => send(method, path, body, etag, token, keepalive));
    } catch (err) {
      throw new Error(`${method} ${path} failed: network error (${(err as Error).message})`, { cause: err });
    }
  };
  let res = await run();
  let err = res.ok ? null : ((await res.json().catch(() => null)) as ApiError | null);
  if (res.status === 403 && /token/i.test(err?.error ?? "")) {
    await loadSession();
    res = await run();
    err = res.ok ? null : ((await res.json().catch(() => null)) as ApiError | null);
  }
  if (!res.ok) throw new ApiWriteError(method, path, res.status, err?.error ?? res.statusText, (err as { code?: string } | null)?.code);
  return (await res.json()) as T;
}

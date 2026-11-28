import type { Approval } from "../../host/approvals.ts";
import type { ManagerRecord, RecoverHow } from "../../host/host.types.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { TranscriptPage } from "../../managers/transcript.read.ts";
import type { PolicyRequest } from "../../policy/policy.types.ts";
import type { DeviceView } from "../../server/devices.store.ts";
import type { ManagerDetail, ManagersList } from "../../server/managers.types.ts";
import { getJson, withQuery } from "./api.client.ts";
import { getSession, loadSession } from "./api.write.ts";
import { applyPatches } from "./policy.write.ts";

const BASE = "/api/managers";

/** A failed managers call; `startHost` is true for the 503 that asks the UI to offer "Start host". */
export class ManagersApiError extends Error {
  constructor(readonly method: string, readonly path: string, readonly status: number, readonly serverMessage: string, readonly startHost = false, readonly stoppedByOwner = false) {
    super(`${method} ${path} failed (${status}): ${serverMessage}`);
    this.name = "ManagersApiError";
  }
}

type Method = "GET" | "POST" | "PUT" | "DELETE";
interface ErrBody { error?: string; action?: string; hostStoppedByOwner?: boolean }

async function once(method: Method, path: string, body: unknown): Promise<Response> {
  const token = method === "GET" ? null : (getSession() ?? (await loadSession())).token;
  try {
    return await fetch(path, {
      method,
      ...(method === "GET" ? { cache: "no-store" as const } : {}),
      headers: { ...(token ? { "X-CM-Token": token } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw new Error(`${method} ${path} failed: network error (${(err as Error).message})`, { cause: err });
  }
}

/** One call; a 403 about the token refetches the session and retries once. Non-2xx throws ManagersApiError. */
export async function call<T>(method: Method, path: string, body?: unknown): Promise<T> {
  let res = await once(method, path, body);
  let err = res.ok ? null : ((await res.json().catch(() => null)) as ErrBody | null);
  if (res.status === 403 && /token/i.test(err?.error ?? "")) {
    await loadSession();
    res = await once(method, path, body);
    err = res.ok ? null : ((await res.json().catch(() => null)) as ErrBody | null);
  }
  if (!res.ok) throw new ManagersApiError(method, path, res.status, err?.error ?? res.statusText, res.status === 503 && err?.action === "start-host", err?.hostStoppedByOwner === true);
  const data = (await res.json()) as T;
  // A GET answers 200 `{ hostDown: true, ... }` while the host is down; surface it as the same startHost error the 503 gave.
  if (isHostDownBody(data)) throw new ManagersApiError(method, path, 503, data.error ?? "host is down", true, data.hostStoppedByOwner === true);
  return data;
}

const isHostDownBody = (v: unknown): v is ErrBody => typeof v === "object" && v !== null && (v as { hostDown?: unknown }).hostDown === true;

const enc = encodeURIComponent;

export const listManagers = () => call<ManagersList>("GET", BASE);
/** One manager's status view: record, ring events, approvals, health. */
export const getManager = (id: string) => call<ManagerDetail>("GET", `${BASE}/${enc(id)}`);
/** Sessions running outside the host, with how each can be continued. */
export const listOutside = () => call<{ items: OutsideSession[] }>("GET", `${BASE}/outside`);
/** "Continue here" (`resume`) or "Fork here" (`fork`) for a session outside the host; the new manager's record. */
export const continueSession = (sessionId: string, mode: "resume" | "fork", cwd?: string) =>
  call<ManagerRecord>("POST", `${BASE}/continue`, { sessionId, mode, ...(cwd ? { cwd } : {}) });
export const startManager = (input: { cwd?: string; agent?: string; prompt?: string; separate?: boolean } = {}) => call<ManagerRecord>("POST", BASE, input);
/** Sends a chat message with a fresh uuid (the host dedupes retries by it); resolves with the uuid used. */
export async function sendMessage(id: string, text: string): Promise<{ accepted: true; uuid: string }> {
  const uuid = crypto.randomUUID();
  return { ...(await call<{ accepted: true }>("POST", `${BASE}/${enc(id)}/messages`, { text, uuid })), uuid };
}
export const interrupt = (id: string) => call<{ accepted: true }>("POST", `${BASE}/${enc(id)}/interrupt`, {});
export const stop = (id: string) => call("POST", `${BASE}/${enc(id)}/stop`, {});
export const pin = (id: string, on: boolean) => call("POST", `${BASE}/${enc(id)}/pin`, { on });
export const recover = (id: string, how: RecoverHow, note?: boolean) => call("POST", `${BASE}/${enc(id)}/recover`, { how, ...(note === undefined ? {} : { note }) });
export const forget = (id: string) => call<{ forgotten: true }>("DELETE", `${BASE}/${enc(id)}`);
/** One page of the saved conversation; pass the previous page's `before` for older messages. */
export const fetchTranscript = (id: string, before?: number | null, limit?: number) =>
  call<TranscriptPage>("GET", withQuery(`${BASE}/${enc(id)}/transcript`, { before: before ?? undefined, limit }));
export const startHost = () => call("POST", `${BASE}/host`, {});
/** Dismisses one host-level warning (`state-corrupt`, `orphans-stopped`); `dismissed: false` when it was already gone. */
export const dismissHostWarning = (code: string) => call<{ dismissed: boolean }>("POST", `${BASE}/host/dismiss`, { code });

export const listApprovals = () => call<{ items: Approval[] }>("GET", "/api/approvals");
/** Answered approvals, newest first. */
export const listApprovalHistory = () => call<{ items: Approval[] }>("GET", "/api/approvals/history");
export const answerApproval = (id: string, answer: { decision: "allow" | "deny"; message?: string; answers?: Record<string, string>; response?: string }) =>
  call<Approval>("POST", `/api/approvals/${enc(id)}`, answer);
export const listPolicyRequests = () => call<{ requests: PolicyRequest[] }>("GET", "/api/policy/requests");
export const answerPolicyRequest = (id: string, decision: "approve" | "temporary" | "deny", note?: string) =>
  call<{ status: "approved" | "denied"; request: PolicyRequest }>("POST", `/api/policy/requests/${enc(id)}`, { decision, ...(note ? { note } : {}) });
/** "Revoke now": puts each temporarily allowed cell back to its `from` value through the Policy page's row PATCH (If-Match from a fresh GET). */
export async function revokeTemporary(temporary: NonNullable<PolicyRequest["temporary"]>): Promise<void> {
  const { etag } = await getJson<{ etag: string }>("/api/policy");
  const patches = Object.entries(temporary.from).map(([key, decision]) => {
    const dot = key.lastIndexOf(".");
    return { row: key.slice(0, dot), body: { [key.slice(dot + 1)]: decision } };
  });
  await applyPatches(patches, etag);
}

export const listDevices = () => call<{ devices: DeviceView[] }>("GET", "/api/devices");
export const revokeDevice = (id: string) => call("DELETE", `/api/devices/${enc(id)}`);
/** Device id → name, for "answered by" labels. */
export const deviceNames = (devices: readonly DeviceView[]): Record<string, string> => Object.fromEntries(devices.map((d) => [d.id, d.name]));

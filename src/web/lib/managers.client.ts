import type { Approval } from "../../host/approvals.ts";
import type { ClaudeUpdateResult } from "../../host/claude.update.ts";
import type { ManagerRecord, RecoverHow } from "../../host/host.types.ts";
import { words } from "../../lang/lang.ts";
import { MANAGERS_BUSY, type ExistingManager } from "../../managers/manager.live.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { TranscriptPage } from "../../managers/transcript.read.ts";
import type { PolicyRequest } from "../../policy/policy.types.ts";
import type { DeviceView } from "../../server/devices.store.ts";
import type { RestartStatus, RestartView } from "../../server/host.restart.api.ts";
import type { DivisionChoices, ManagerDetail, ManagersList } from "../../server/managers.types.ts";
import { withQuery } from "./api.client.ts";
import { whenFresh } from "./api.store.ts";
import { ApiWriteError, getSession, loadSession, WRITE_WAIT_MS, writeRequest } from "./api.write.ts";
import { hostDownLoad, isHostDownText } from "./host.down.ts";

const BASE = "/api/managers";

/** A failed managers call; `startHost` is true for the 503 that asks the UI to offer "Start host". */
export class ManagersApiError extends Error {
  /** A status without a reason of the server's own (read.retry.ts). */
  unanswered = false;
  /** `existing`: on a start refused with code manager-exists, the live manager to open instead. */
  constructor(readonly method: string, readonly path: string, readonly status: number, readonly serverMessage: string, readonly startHost = false, readonly stoppedByOwner = false, readonly code?: string, readonly existing?: ExistingManager) {
    super(isHostDownText(serverMessage) ? serverMessage : `${method} ${path} failed (${status}): ${serverMessage}`);
    this.name = "ManagersApiError";
  }
}

/** What the owner reads when the request never got an answer. */
export const NO_ANSWER = "The dashboard did not answer";
const BUSY_SAY = words(
  { busy: (_max: string, sent: string) => sent },
  { busy: (max, _sent) => `Sudah ada ${max} chat yang berjalan dan semuanya sibuk. Tunggu satu selesai, atau hentikan satu.` },
);

/** How the server's sentence starts when the host is stopped (host.client.ts); the socket path and errno follow. */
export const HOST_DOWN = "claude-manager host is not running";
const DOWN_SAY = words({ down: "Claude is not running." }, { down: "Claude tidak berjalan." });

const saidBy = (e: unknown): string => (e instanceof ManagersApiError || e instanceof ApiWriteError ? e.serverMessage : e instanceof Error ? e.message : String(e));
export const isHostDown = (e: unknown): boolean => saidBy(e).startsWith(HOST_DOWN);

/** An error in the owner's words: what the server said (by its code or its first words where the page has words for it), without the request it was about. */
export function whyOf(e: unknown): string {
  if (e instanceof ManagersApiError && e.code === MANAGERS_BUSY) {
    const max = /\((\d+)\)/.exec(e.serverMessage)?.[1];
    if (max) return BUSY_SAY().busy(max, e.serverMessage);
  }
  if (!isHostDown(e)) return saidBy(e);
  console.warn(`the host is stopped: ${e instanceof Error ? e.message : saidBy(e)}`);
  return DOWN_SAY().down;
}

type Method ="GET" | "POST" | "PUT" | "DELETE";
interface ErrBody { error?: string; code?: string; action?: string; hostStoppedByOwner?: boolean; existing?: ExistingManager }

async function once(method: Method, path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  if (method !== "GET") await whenFresh(WRITE_WAIT_MS);
  const token = method === "GET" ? null : (getSession() ?? (await loadSession())).token;
  const send = () => fetch(path, {
    method,
    ...(method === "GET" ? { cache: "no-store" as const } : {}),
    headers: { ...(token ? { "X-CM-Token": token } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  try {
    return await (method === "GET" ? send() : writeRequest(send));
  } catch (err) {
    if (!signal?.aborted) console.warn(`${method} ${path} failed: network error (${(err as Error).message})`);
    throw new ManagersApiError(method, path, 0, NO_ANSWER);
  }
}

/** One call; a 403 about the token refetches the session and retries once. Non-2xx throws ManagersApiError. */
export async function call<T>(method: Method, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res = await once(method, path, body, signal);
  let err = res.ok ? null : ((await res.json().catch(() => null)) as ErrBody | null);
  if (res.status === 403 && /token/i.test(err?.error ?? "")) {
    await loadSession();
    res = await once(method, path, body, signal);
    err = res.ok ? null : ((await res.json().catch(() => null)) as ErrBody | null);
  }
  if (!res.ok) {
    const down = res.status === 503 && err?.action === "start-host";
    const why = err?.error ?? res.statusText;
    const failed = new ManagersApiError(method, path, res.status, down && method === "GET" ? hostDownLoad(path, why) : why, down, err?.hostStoppedByOwner === true, err?.code, err?.existing);
    failed.unanswered = !err?.error;
    throw failed;
  }
  const data = (await res.json()) as T;
  // A GET answers 200 `{ hostDown: true, ... }` while the host is down; surface it as the same startHost error the 503 gave.
  if (isHostDownBody(data)) throw new ManagersApiError(method, path, 503, hostDownLoad(path, data.error ?? "host is down"), true, data.hostStoppedByOwner === true);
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
export const continueSession = (sessionId: string, mode: "resume" | "fork", cwd?: string, agent?: string, workspace?: boolean) =>
  call<ManagerRecord>("POST", `${BASE}/continue`, { sessionId, mode, ...(cwd ? { cwd } : {}), ...(agent ? { agent } : {}), ...(workspace ? { workspace: true } : {}) });
/** `division` starts that division's manager (`default` = the plain manager); do not combine it with `agent`. `confirmNew`: the owner chose to start another next to a live one (else 409 manager-exists). */
export const startManager = (input: { cwd?: string; agent?: string; division?: string; prompt?: string; separate?: boolean; workspace?: boolean; confirmNew?: boolean } = {}) => call<ManagerRecord>("POST", BASE, input);
/** Divisions a manager can start for, and the one set as default for `cwd` (`default` = the implicit Default). */
export const getDivisionChoices = (cwd?: string) => call<DivisionChoices>("GET", `${BASE}/divisions${cwd ? `?cwd=${enc(cwd)}` : ""}`);
/** Sends a chat message under `uuid` (a fresh one unless the caller keeps it: the host answers a resend of one uuid without a second turn); resolves with the uuid used. */
export async function sendMessage(id: string, text: string, uuid: string = crypto.randomUUID()): Promise<{ accepted: true; uuid: string }> {
  return { ...(await call<{ accepted: true }>("POST", `${BASE}/${enc(id)}/messages`, { text, uuid })), uuid };
}

/** The request may have reached the host though no answer came back: no reply at all, or the dashboard's timeout statuses. A refusal (4xx, "Start host") is not. */
export const outcomeUnknown = (e: unknown): boolean => e instanceof ManagersApiError && !e.startHost && [0, 502, 503, 504].includes(e.status);

/** Asks to see whether the message landed: `go` is a send under the same uuid, so the host answers it from its ledger when the first one arrived. */
export const ASK_AGAIN_MS: readonly number[] = [1000, 3000, 6000];

/** An unknown outcome that stayed unknown: the message may or may not have arrived, so it is never called "Not sent". */
export class NotConfirmedError extends Error {
  constructor(options?: ErrorOptions) {
    super("the dashboard did not answer, so it may still have arrived. Check the chat before sending it again.", options);
    this.name = "NotConfirmedError";
  }
}

/**
 * Runs `go`; on an unknown outcome runs it again after each wait in `waits`, or as long as `waits` names one (`go` must send under
 * the same uuid, so a message that did land is answered, not sent twice). Resolves with the first answer; a refusal throws as it is; an outcome
 * still unknown at the end throws NotConfirmedError.
 */
export async function sendUntilLanded<T>(go: () => Promise<T>, waits: readonly number[] | ((i: number) => number | undefined) = ASK_AGAIN_MS, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  for (let i = 0; ; i++) {
    let wait: number | undefined;
    try {
      return await go();
    } catch (err) {
      if (!outcomeUnknown(err)) throw err;
      wait = typeof waits === "function" ? waits(i) : waits[i];
      if (wait === undefined) throw new NotConfirmedError({ cause: err });
    }
    await sleep(wait);
  }
}
/** A quick question beside a working chat: the chat never sees it. Aborting ends the run. */
export const askAside = (id: string, question: string, signal: AbortSignal) => call<{ answer: string; costUsd: number }>("POST", `${BASE}/${enc(id)}/aside`, { question }, signal);
/** Asks for a message back before the manager reads it; true only when it will not run. Asking again after a lost answer is safe. */
export const takeBack = (id: string, uuid: string): Promise<boolean> =>
  sendUntilLanded(() => call<{ takenBack: boolean }>("POST", `${BASE}/${enc(id)}/take-back`, { uuid })).then((r) => r.takenBack);
export const interrupt = (id: string) => call<{ accepted: true }>("POST", `${BASE}/${enc(id)}/interrupt`, {});
export const stop = (id: string) => call("POST", `${BASE}/${enc(id)}/stop`, {});
export const pin = (id: string, on: boolean) => call("POST", `${BASE}/${enc(id)}/pin`, { on });
export const recover = (id: string, how: RecoverHow, note?: boolean) => call("POST", `${BASE}/${enc(id)}/recover`, { how, ...(note === undefined ? {} : { note }) });
/** A full chat goes on in a new one, which takes its open requests and questions along; asking again gives the same new chat. */
export const goOnInNewChat = (id: string) => call<ManagerRecord>("POST", `${BASE}/${enc(id)}/recover`, { how: "next" });
/** Sets (null clears) the manager's display name; the record comes back. */
export const rename = (id: string, name: string | null) => call<ManagerRecord>("POST", `${BASE}/${enc(id)}/rename`, { name });
export const forget = (id: string) => call<{ forgotten: true }>("DELETE", `${BASE}/${enc(id)}`);
/** One page of the saved conversation; pass the previous page's `before` for older messages. */
export const fetchTranscript = (id: string, before?: number | null, limit?: number) =>
  call<TranscriptPage>("GET", withQuery(`${BASE}/${enc(id)}/transcript`, { before: before ?? undefined, limit }));
export const startHost = () => call("POST", `${BASE}/host`, {});
/** Starts an engine restart in the background (running chats keep going); answers at once. */
export const restartHost = () => call<RestartStatus>("POST", `${BASE}/host/restart`, {});
/** Where the last engine restart stands (with its report), whether one is in flight, and a waiting dashboard update. */
export const getRestartStatus = () => call<RestartView>("GET", `${BASE}/host/restart`);
/** Dismisses one host-level warning (`state-corrupt`, `orphans-stopped`); `dismissed: false` when it was already gone. */
export const dismissHostWarning = (code: string) => call<{ dismissed: boolean }>("POST", `${BASE}/host/dismiss`, { code });
/** Runs `claude update` on the binary the host uses and re-reads its version (this computer only). */
export const updateClaudeCode = () => call<ClaudeUpdateResult>("POST", `${BASE}/host/claude-update`, {});

export const listApprovals = () => call<{ items: Approval[] }>("GET", "/api/approvals");
/** Answered approvals, newest first. */
export const listApprovalHistory = () => call<{ items: Approval[] }>("GET", "/api/approvals/history");
/** `always: true` with an allow = allow, and remember the rule for this project (the host offered `suggestions`). */
export const answerApproval = (id: string, answer: { decision: "allow" | "deny"; always?: true; message?: string; answers?: Record<string, string>; response?: string }) =>
  call<Approval>("POST", `/api/approvals/${enc(id)}`, answer);
export const listPolicyRequests = () => call<{ requests: PolicyRequest[] }>("GET", "/api/policy/requests");
export const answerPolicyRequest = (id: string, decision: "approve" | "temporary" | "deny", note?: string) =>
  call<{ status: "approved" | "denied"; request: PolicyRequest }>("POST", `/api/policy/requests/${enc(id)}`, { decision, ...(note ? { note } : {}) });
export const listDevices = () => call<{ devices: DeviceView[] }>("GET", "/api/devices");
export const revokeDevice = (id: string) => call("DELETE", `/api/devices/${enc(id)}`);
/** Device id → name, for "answered by" labels. */
export const deviceNames = (devices: readonly DeviceView[]): Record<string, string> => Object.fromEntries(devices.map((d) => [d.id, d.name]));

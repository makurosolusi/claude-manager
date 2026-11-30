import { loadConfig } from "../config/config.store.ts";
import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { loadManifest, skippedPresets } from "../install/install.manifest.ts";
import { previewRequest, type RequestPreview } from "../policy/policy.request.review.ts";
import { readRequests } from "../policy/policy.requests.store.ts";
import type { PolicyRequest } from "../policy/policy.types.ts";
import { requestInfo } from "./access.guard.ts";
import { deviceOf } from "./devices.store.ts";
import type { ApiModule } from "./api.routes.ts";
import { hostDownResponse } from "./host.down.ts";
import { privateChanges } from "./policy.api.ts";
import { maskPaths } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// Policy change requests (PLAN/10 §8): the list reads the file directly (works read-only, no host); answers go through the host.

export const REQUESTS_PATH = "/api/policy/requests";
export const ANSWER_NOTE_MAX = 500;
const ID_RE = /^\/api\/policy\/requests\/([A-Za-z0-9-]{1,64})$/;
const LOOPBACK = "loopback";
const HTTP = { badRequest: 400 } as const;

/** Sends one verb to the host; injectable so tests and the watcher need no socket. */
export type HostCaller = (req: { verb: string; args: unknown }) => Promise<unknown>;
export const defaultCall: HostCaller = (req) => hostCall(req as HostCall);

export type RequestView = PolicyRequest & { preview?: RequestPreview; previewError?: string };

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string, extra: object = {}) => Response.json({ error, ...extra }, { status });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The newest requests returned by the list; the host already caps pending at REQUESTS_PENDING_MAX, this bounds a hand-edited file. */
export const MAX_PENDING_LIST = 200;

export interface RequestsList { requests: RequestView[]; total: number; truncated: boolean }

/** The newest MAX_PENDING_LIST stored requests with `total` and `truncated`; pending ones carry a `preview` (or `previewError` when their cells no longer apply). */
async function listView(): Promise<RequestsList> {
  const all = readRequests(); // oldest first
  const requests = all.slice(-MAX_PENDING_LIST);
  const config = requests.some((r) => r.status === "pending") ? await loadConfig() : undefined;
  const skipped = config ? skippedPresets(await loadManifest()) : [];
  const views = await Promise.all(requests.map(async (r): Promise<RequestView> => {
    if (r.status !== "pending" || !config) return r;
    try {
      const preview = await previewRequest(config, r, skipped);
      return { ...r, preview: { ...preview, settings: privateChanges(preview.settings) } };
    } catch (err) {
      return { ...r, previewError: maskPaths((err as Error).message) };
    }
  }));
  return { requests: views, total: all.length, truncated: all.length > requests.length };
}

/** 400 text for a bad POST body, else the validated answer. */
function answerInput(body: unknown): { decision: "approve" | "temporary" | "deny"; note?: string } | string {
  if (!isObject(body)) return "body must be a JSON object";
  if (body.decision !== "approve" && body.decision !== "temporary" && body.decision !== "deny") return 'decision: expected "approve", "temporary" or "deny"';
  if (body.note !== undefined && (typeof body.note !== "string" || body.note.length > ANSWER_NOTE_MAX)) return `note: expected text up to ${ANSWER_NOTE_MAX} characters`;
  return { decision: body.decision, ...(body.note ? { note: body.note } : {}) };
}

/** Host errors as HTTP: the host's own 4xx pass through, host down → 503 + start-host. Anything else is a real bug and rethrows. */
function hostFailure(err: unknown): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return fail(err.status, err.message);
  throw err;
}

/** Who answers, same as approvals: the paired device id, or "loopback". The UI maps an id to the device name. */
const answeredBy = (req: Request) => (requestInfo(req).loopback ? LOOPBACK : (deviceOf(req)?.id ?? "unknown"));

/** The module, with the host caller injectable for tests. */
export function makePolicyRequestsModule(call: HostCaller): ApiModule {
  return {
    matches: (p) => clean(p) === REQUESTS_PATH || ID_RE.test(clean(p)),
    isWrite: (method, p) => method === "POST" && ID_RE.test(clean(p)),
    read: (_db, url) => (clean(url.pathname) === REQUESTS_PATH ? listView().then((list) => Response.json(list)) : undefined),
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: ID_RE.test(clean(pathname)) });
      if (!checked.ok) return checked.res;
      const input = answerInput(checked.body);
      if (typeof input === "string") return fail(HTTP.badRequest, input);
      const id = ID_RE.exec(clean(pathname))![1]!;
      try {
        return Response.json(await call({ verb: "policy.answer", args: { id, ...input, by: answeredBy(req) } }));
      } catch (err) {
        return hostFailure(err);
      }
    },
  };
}

export const policyRequestsModule: ApiModule = makePolicyRequestsModule(defaultCall);

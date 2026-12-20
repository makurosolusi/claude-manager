import type { ConnEntry, TierModels } from "../claude/connections.types.ts";
import { entryFp } from "../claude/connection.fingerprint.ts";
import { fetchModelIds, mapModel, modelsPrefixes, suggestModels } from "./gateway.models.ts";
import { toOpenAI } from "./gateway.request.ts";
import { anthropicError, fromOpenAI, NETWORK_FAILURE, type UpstreamError } from "./gateway.response.ts";
import { translateStream } from "./gateway.stream.ts";
import type { AnthropicRequest, OpenAIChatRequest, OpenAIChatResponse } from "./gateway.types.ts";

// One translated call to an OpenAI-type provider (plan §4 "Upstream call"): model mapping, the chat/completions fetch,
// the one-time `max_tokens` fallback and the error mapping. No other retries: Claude Code retries itself. Upstream text
// is read only to decide the fallback and the billing class; it is never forwarded or logged.

/**
 * Per-gateway memory, keyed by entry id, base URL and token fingerprint: models that want `max_tokens`, suggested tier
 * maps, and when a failed `/models` lookup may be tried again.
 */
export interface UpstreamMemory {
  legacy: Set<string>;
  /** Models that reject `reasoning_effort`. */
  noReasoning: Set<string>;
  suggested: Map<string, TierModels>;
  modelsFailedUntil: Map<string, number>;
}

export const newMemory = (): UpstreamMemory => ({ legacy: new Set(), noReasoning: new Set(), suggested: new Map(), modelsFailedUntil: new Map() });

/** A failed `/models` lookup is not repeated for this long, so every request does not wait on it. */
export const MODELS_RETRY_MS = 60_000;
/** Upper bound on one `/models` lookup before a request falls back to the requested name. */
export const MODELS_TIMEOUT_MS = 5_000;
const LEGACY_PARAM = /max_completion_tokens/;
const REASONING_PARAM = /reasoning_effort/;
/** The provider does not know the parameter (not a value it rejects, such as "too large"). */
const LEGACY_REASON = /unsupported|not supported|unknown|unrecogni[sz]ed|not allowed|not permitted/i;

const NOT_JSON = "OpenAI-type provider answered with something that is not JSON; check the base URL";

const trimSlash = (s: string) => s.trim().replace(/\/+$/, "");
const routeKey = (e: ConnEntry) => `${e.id}\0${trimSlash(e.baseUrl ?? "")}\0${entryFp(e)}`;

/** Upstream fetches never follow a redirect, so the key is only ever sent to the configured base URL. */
export const noRedirect = (f: typeof fetch): typeof fetch => ((url: string | URL | Request, init?: RequestInit) => f(url, { ...init, redirect: "error" })) as typeof fetch;

/** The entry's tier map, else a suggestion from its `/models` list (cached per route), else none. */
export async function tierMap(e: ConnEntry, mem: UpstreamMemory, f: typeof fetch, signal: AbortSignal): Promise<TierModels | undefined> {
  if (e.models && Object.keys(e.models).length) return e.models;
  const key = routeKey(e);
  const hit = mem.suggested.get(key);
  if (hit) return hit;
  if ((mem.modelsFailedUntil.get(key) ?? 0) > Date.now()) return undefined;
  const lookup = AbortSignal.any([signal, AbortSignal.timeout(MODELS_TIMEOUT_MS)]);
  for (const prefix of modelsPrefixes(e.baseUrl ?? "")) {
    const ids = await fetchModelIds(prefix, e.token ?? "", lookup, noRedirect(f));
    if (!ids) continue;
    const s = suggestModels(ids);
    mem.suggested.set(key, s);
    return s;
  }
  mem.modelsFailedUntil.set(key, Date.now() + MODELS_RETRY_MS);
  return undefined; // unlisted: the requested name passes through
}

function post(e: ConnEntry, req: OpenAIChatRequest, f: typeof fetch, signal: AbortSignal): Promise<Response> {
  return noRedirect(f)(`${trimSlash(e.baseUrl ?? "")}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${e.token ?? ""}`, "content-type": "application/json" },
    body: JSON.stringify(req),
    signal,
  });
}

function errorResponse(status: number, upstream: UpstreamError | null, retryAfter?: string | null): Response {
  const a = anthropicError(status, upstream, retryAfter);
  return new Response(JSON.stringify(a.body), { status: a.status, headers: a.headers });
}

/** The `error.code` / `error.type` / `error.message` of an upstream error body, as strings; null when it has none. */
function errorFields(text: string): UpstreamError | null {
  try {
    const err = (JSON.parse(text) as { error?: { code?: unknown; type?: unknown; message?: unknown } })?.error;
    if (!err || typeof err !== "object") return null;
    return {
      ...(err.code != null ? { code: String(err.code) } : {}),
      ...(typeof err.type === "string" ? { type: err.type } : {}),
      ...(typeof err.message === "string" ? { message: err.message } : {}),
    };
  } catch {
    return null; // not JSON: classified by status alone
  }
}

/**
 * Sends `body` (an Anthropic Messages request) to `e`'s provider and answers in Anthropic shape: a message, an SSE
 * stream, or an Anthropic error with the real status. `signal` is the client's: its disconnect aborts the upstream call.
 */
export async function forward(e: ConnEntry, body: AnthropicRequest, o: { fetch: typeof fetch; signal: AbortSignal; mem: UpstreamMemory }): Promise<Response> {
  const requested = typeof body.model === "string" ? body.model : "";
  let res: Response;
  let toolNames: Map<string, string>;
  // The answer names the provider model that served it: Claude Code logs that name, so ingest prices the turn on it
  // (provider estimates in src/ingest/pricing.service.ts), not on the Claude rates of the name it asked for.
  let model = requested;
  try {
    model = mapModel(requested, await tierMap(e, o.mem, o.fetch, o.signal));
    const key = `${routeKey(e)}\0${model}`;
    let sent: OpenAIChatRequest;
    const send = async () => {
      const t = toOpenAI(body, { model, legacyMaxTokens: o.mem.legacy.has(key), noReasoningEffort: o.mem.noReasoning.has(key) });
      toolNames = t.toolNames;
      sent = t.req;
      return post(e, t.req, o.fetch, o.signal);
    };
    res = await send();
    // Each fallback applies at most once per call: once remembered, its parameter is no longer sent.
    while (res.status === 400) {
      const text = await res.text();
      const known = LEGACY_REASON.test(text);
      const memo =
        known && sent!.max_completion_tokens !== undefined && LEGACY_PARAM.test(text) ? o.mem.legacy
        : known && sent!.reasoning_effort !== undefined && REASONING_PARAM.test(text) ? o.mem.noReasoning
        : null;
      if (!memo) return errorResponse(res.status, errorFields(text));
      memo.add(key);
      res = await send();
    }
  } catch {
    return errorResponse(NETWORK_FAILURE, null); // fetch failed, DNS, refused, a redirect, or the client went away
  }
  if (!res.ok) return errorResponse(res.status, errorFields(await res.text().catch(() => "")), res.headers.get("retry-after"));
  if (body.stream && res.body) {
    return new Response(translateStream(res.body, { model, toolNames: toolNames! }), {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  }
  try {
    return Response.json(fromOpenAI((await res.json()) as OpenAIChatResponse, { model, toolNames: toolNames! }));
  } catch {
    // A 2xx whose body is not JSON: a broken upstream or a wrong base URL (an HTML page, say).
    return Response.json({ type: "error", error: { type: "api_error", message: NOT_JSON } }, { status: 502 });
  }
}

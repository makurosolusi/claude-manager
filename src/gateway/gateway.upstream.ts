import type { ConnEntry, TierModels } from "../claude/connections.types.ts";
import { entryFp } from "../claude/connection.fingerprint.ts";
import { fetchModelIds, mapModel, modelsPrefixes, suggestModels } from "./gateway.models.ts";
import { toOpenAI, withoutImages } from "./gateway.request.ts";
import { noteFailure } from "./gateway.failures.ts";
import { countTokens } from "./gateway.local.ts";
import { failPoint, learnFail, learnOk, limitKey, readLimits, realTokens, tooBig, writeLimits, type LimitsState } from "./gateway.limits.ts";
import { anthropicError, contextExceeded, fromOpenAI, NETWORK_FAILURE, promptTooLong, type UpstreamError } from "./gateway.response.ts";
import { translateStream } from "./gateway.stream.ts";
import type { AnthropicRequest, OpenAIChatRequest, OpenAIChatResponse } from "./gateway.types.ts";

// One translated call to an OpenAI-type provider (plan §4 "Upstream call"): model mapping, the chat/completions fetch,
// the one-time fallbacks (`max_tokens`, no reasoning effort, no pictures) and the error mapping. No other retries: Claude
// Code retries itself. Upstream text is read only to decide the fallback and the billing class; it is never forwarded or logged.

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
  /** Route + dropped-tool set already logged, so a long chat logs each cut once. */
  droppedLogged: Set<string>;
}

export const newMemory = (): UpstreamMemory => ({ legacy: new Set(), noReasoning: new Set(), suggested: new Map(), modelsFailedUntil: new Map(), droppedLogged: new Set() });

/** A failed `/models` lookup is not repeated for this long, so every request does not wait on it. */
export const MODELS_RETRY_MS = 60_000;
/** Upper bound on one `/models` lookup before a request falls back to the requested name. */
export const MODELS_TIMEOUT_MS = 5_000;
/** How providers refuse a request with pictures: the statuses used for it, with words about them in the error. */
const IMAGE_REFUSAL_STATUSES: ReadonlySet<number> = new Set([400, 404, 415, 422]);
const IMAGE_REFUSED = /image|vision|modalit/i;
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
  let limitK = "";
  const est = countTokens(body).input_tokens;
  /** Updates the stored limits; a disk failure is logged and never fails the request. */
  const learn = (f: (s: LimitsState) => boolean) => {
    try {
      const s = readLimits();
      if (f(s)) writeLimits(s);
    } catch (err) {
      console.warn(`gateway: connection limits not saved: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  /** One line per "too large" answer, to diagnose from: never upstream text, token, fingerprint or URL. */
  const logRefusal = (by: number | "local", tokens: number) =>
    console.warn(`gateway: connection ${e.id} refused a prompt as too large (${by}): ~${tokens} estimated tokens, known limit ${failPoint(readLimits().limits[limitK])?.tokens ?? "none"}`);
  /** An upstream failure: remembered for the turn's cause, and learned from when it says the prompt was too large. */
  const failed = (status: number, upstream: UpstreamError | null, retryAfter?: string | null): Response => {
    const r = readLimits().limits[limitK];
    const size = { tokens: realTokens(r, est), okTokens: r?.okTokens ?? null };
    const a = anthropicError(status, upstream, retryAfter, size);
    noteFailure({ entryId: e.id, at: Date.now(), kind: status === NETWORK_FAILURE ? "network" : "status", status: status === NETWORK_FAILURE ? null : status, type: a.body.error.type });
    if (limitK && a.sizeRefusal) {
      if (a.learnable) learn((s) => learnFail(s, limitK, est, Date.now()));
      logRefusal(status, size.tokens);
    }
    return new Response(JSON.stringify(a.body), { status: a.status, headers: a.headers });
  };
  // The answer names the provider model that served it: Claude Code logs that name, so ingest prices the turn on it
  // (provider estimates in src/ingest/pricing.service.ts), not on the Claude rates of the name it asked for.
  let model = requested;
  try {
    model = mapModel(requested, await tierMap(e, o.mem, o.fetch, o.signal));
    const key = `${routeKey(e)}\0${model}`;
    limitK = limitKey(e.id, entryFp(e), model);
    // A prompt at or over a size this provider just refused would be refused again: answer at once (1 h backstop).
    const known = readLimits().limits[limitK];
    if (tooBig(known, est, Date.now())) {
      logRefusal("local", realTokens(known, est));
      return promptTooLong();
    }
    let sent: OpenAIChatRequest;
    let asked = body;
    const send = async () => {
      const t = toOpenAI(asked, { model, legacyMaxTokens: o.mem.legacy.has(key), noReasoningEffort: o.mem.noReasoning.has(key) });
      const cut = `${key}\0${t.dropped.join("\0")}`;
      if (t.dropped.length && !o.mem.droppedLogged.has(cut)) {
        o.mem.droppedLogged.add(cut);
        console.warn(`gateway: connection ${e.id} left out ${t.dropped.length} tools (provider tool cap): ${t.dropped.join(", ")}`);
      }
      toolNames = t.toolNames;
      sent = t.req;
      return post(e, t.req, o.fetch, o.signal);
    };
    res = await send();
    // Each fallback applies at most once per call: once remembered, its parameter is no longer sent.
    // Pictures of earlier turns come back in every request of a chat, so a provider that takes none would refuse the chat
    // for good: it is asked once more without them. Not remembered: the refusal may be about one bad picture only.
    while (IMAGE_REFUSAL_STATUSES.has(res.status)) {
      const text = await res.text();
      const plain = IMAGE_REFUSED.test(text) && !contextExceeded(res.status, errorFields(text)) ? withoutImages(asked.messages) : null;
      if (plain) {
        asked = { ...asked, messages: plain };
        res = await send();
        continue;
      }
      const known = res.status === 400 && LEGACY_REASON.test(text);
      const memo =
        known && sent!.max_completion_tokens !== undefined && LEGACY_PARAM.test(text) ? o.mem.legacy
        : known && sent!.reasoning_effort !== undefined && REASONING_PARAM.test(text) ? o.mem.noReasoning
        : null;
      if (!memo) return failed(res.status, errorFields(text));
      memo.add(key);
      res = await send();
    }
  } catch {
    return failed(NETWORK_FAILURE, null); // fetch failed, DNS, refused, a redirect, or the client went away
  }
  if (!res.ok) return failed(res.status, errorFields(await res.text().catch(() => "")), res.headers.get("retry-after"));
  if (body.stream && res.body) {
    const onDone: NonNullable<Parameters<typeof translateStream>[1]["onDone"]> = (r) => {
      if (r.ok) {
        const n = r.usage?.prompt_tokens;
        if (typeof n === "number") learn((s) => learnOk(s, limitK, est, n, Date.now()));
      } else {
        noteFailure({ entryId: e.id, at: Date.now(), kind: r.kind === "overloaded" ? "status" : "stream", status: r.kind === "overloaded" ? 529 : null, type: r.kind === "overloaded" ? "overloaded_error" : "api_error" });
      }
    };
    return new Response(translateStream(res.body, { model, toolNames: toolNames!, onDone }), {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  }
  try {
    const json = (await res.json()) as OpenAIChatResponse;
    const n = json.usage?.prompt_tokens;
    if (typeof n === "number") learn((s) => learnOk(s, limitK, est, n, Date.now()));
    return Response.json(fromOpenAI(json, { model, toolNames: toolNames! }));
  } catch {
    // A 2xx whose body is not JSON: a broken upstream or a wrong base URL (an HTML page, say).
    return Response.json({ type: "error", error: { type: "api_error", message: NOT_JSON } }, { status: 502 });
  }
}

import type { ConnEntry, TierModels } from "../claude/connections.types.ts";
import { entryFp } from "../claude/connection.fingerprint.ts";
import { fetchModelIds, mapModel, modelsPrefixes, suggestModels } from "./gateway.models.ts";
import { toOpenAI } from "./gateway.request.ts";
import { anthropicError, fromOpenAI, NETWORK_FAILURE } from "./gateway.response.ts";
import { translateStream } from "./gateway.stream.ts";
import type { AnthropicRequest, OpenAIChatRequest, OpenAIChatResponse } from "./gateway.types.ts";

// One translated call to an OpenAI-type provider (plan §4 "Upstream call"): model mapping, the chat/completions fetch,
// the one-time `max_tokens` fallback and the error mapping. No other retries: Claude Code retries itself. Upstream text
// is read only to decide the fallback and the billing class; it is never forwarded or logged.

/** Per-gateway memory: models that want `max_tokens`, and suggested tier maps per entry and token. */
export interface UpstreamMemory { legacy: Set<string>; suggested: Map<string, TierModels> }

export const newMemory = (): UpstreamMemory => ({ legacy: new Set(), suggested: new Map() });

const LEGACY_HINT = /max_completion_tokens/;

const trimSlash = (s: string) => s.trim().replace(/\/+$/, "");

/** The entry's tier map, else a suggestion from its `/models` list (cached per entry and token), else none. */
async function tierMap(e: ConnEntry, mem: UpstreamMemory, f: typeof fetch, signal: AbortSignal): Promise<TierModels | undefined> {
  if (e.models && Object.keys(e.models).length) return e.models;
  const key = `${e.id}\0${entryFp(e)}`;
  const hit = mem.suggested.get(key);
  if (hit) return hit;
  for (const prefix of modelsPrefixes(e.baseUrl ?? "")) {
    const ids = await fetchModelIds(prefix, e.token ?? "", signal, f);
    if (!ids) continue;
    const s = suggestModels(ids);
    mem.suggested.set(key, s);
    return s;
  }
  return undefined; // unlisted: the requested name passes through
}

function post(e: ConnEntry, req: OpenAIChatRequest, f: typeof fetch, signal: AbortSignal): Promise<Response> {
  return f(`${trimSlash(e.baseUrl ?? "")}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${e.token ?? ""}`, "content-type": "application/json" },
    body: JSON.stringify(req),
    signal,
  });
}

function errorResponse(status: number, upstream: { code?: string; type?: string } | null, retryAfter?: string | null): Response {
  const a = anthropicError(status, upstream, retryAfter);
  return new Response(JSON.stringify(a.body), { status: a.status, headers: a.headers });
}

/** The `error.code` / `error.type` of an upstream error body, as strings; null when it has none. */
function errorFields(text: string): { code?: string; type?: string } | null {
  try {
    const err = (JSON.parse(text) as { error?: { code?: unknown; type?: unknown } })?.error;
    if (!err || typeof err !== "object") return null;
    return {
      ...(err.code != null ? { code: String(err.code) } : {}),
      ...(typeof err.type === "string" ? { type: err.type } : {}),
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
  try {
    const model = mapModel(requested, await tierMap(e, o.mem, o.fetch, o.signal));
    const legacyKey = `${e.id}\0${model}`;
    const send = async (legacyMaxTokens: boolean) => {
      const t = toOpenAI(body, { model, legacyMaxTokens });
      toolNames = t.toolNames;
      return post(e, t.req, o.fetch, o.signal);
    };
    res = await send(o.mem.legacy.has(legacyKey));
    if (res.status === 400 && !o.mem.legacy.has(legacyKey) && typeof body.max_tokens === "number") {
      const text = await res.text();
      if (LEGACY_HINT.test(text)) {
        o.mem.legacy.add(legacyKey);
        res = await send(true);
      } else return errorResponse(res.status, errorFields(text));
    }
  } catch {
    return errorResponse(NETWORK_FAILURE, null); // fetch failed, DNS, refused, or the client went away
  }
  if (!res.ok) return errorResponse(res.status, errorFields(await res.text().catch(() => "")), res.headers.get("retry-after"));
  if (body.stream && res.body) {
    return new Response(translateStream(res.body, { model: requested, toolNames: toolNames! }), {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  }
  try {
    return Response.json(fromOpenAI((await res.json()) as OpenAIChatResponse, { model: requested, toolNames: toolNames! }));
  } catch {
    return errorResponse(502, null); // a 2xx whose body is not JSON: a broken upstream
  }
}

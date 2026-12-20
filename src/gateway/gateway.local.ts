import type { ConnEntry } from "../claude/connections.types.ts";
import { fetchModelIds, modelsPrefixes, VIA_PREFIX, type Tier } from "./gateway.models.ts";
import type { AnthropicRequest } from "./gateway.types.ts";
import { MODELS_TIMEOUT_MS, noRedirect, tierMap, type UpstreamMemory } from "./gateway.upstream.ts";

// Endpoints the gateway answers itself for OpenAI-type connections (plan §11 phase 3): a token-count estimate and the
// model list Claude Code's discovery reads. Neither spends provider tokens.

/** Rough characters per token for English and code; the estimate is labelled as such. */
const CHARS_PER_TOKEN = 4;
/** An image or document counts as this many tokens (about Anthropic's cost of a 1.15 MP image). */
const ATTACHMENT_TOKENS = 1600;

/** Characters of every string, number and key under `v`; images and documents count as `ATTACHMENT_TOKENS`. */
function chars(v: unknown): number {
  if (typeof v === "string") return v.length;
  if (typeof v === "number" || typeof v === "boolean") return String(v).length;
  if (Array.isArray(v)) return v.reduce((n: number, x) => n + chars(x), 0);
  if (!v || typeof v !== "object") return 0;
  const o = v as Record<string, unknown>;
  if (o.type === "image" || o.type === "document") return ATTACHMENT_TOKENS * CHARS_PER_TOKEN;
  return Object.entries(o).reduce((n, [k, x]) => n + (k === "cache_control" || k === "type" ? 0 : k.length + chars(x)), 0);
}

/**
 * `/v1/messages/count_tokens` in Anthropic's shape, `{input_tokens}`. An ESTIMATE: characters / 4 over the system
 * prompt, messages and tools, since OpenAI-type providers have no counting endpoint and tokenizers differ by model.
 */
export function countTokens(body: Partial<AnthropicRequest>): { input_tokens: number } {
  const n = chars(body.system) + chars(body.messages) + chars(body.tools);
  return { input_tokens: Math.ceil(n / CHARS_PER_TOKEN) };
}

const TIER_LABEL: Record<Tier, string> = { opus: "Heavy", sonnet: "Normal", haiku: "Light" };

/** The provider's own model ids for an OpenAI-type entry; empty when its list cannot be read in time. */
async function providerIds(e: ConnEntry, f: typeof fetch, signal: AbortSignal): Promise<string[]> {
  const lookup = AbortSignal.any([signal, AbortSignal.timeout(MODELS_TIMEOUT_MS)]);
  for (const prefix of modelsPrefixes(e.baseUrl ?? "")) {
    const ids = await fetchModelIds(prefix, e.token ?? "", lookup, noRedirect(f));
    if (ids) return ids;
  }
  return [];
}

/**
 * `GET /v1/models` in Anthropic's list shape: the entry's tier models first (its saved map, else the suggested one),
 * then, for OpenAI-type entries, the rest of the provider's list. Ids carry `VIA_PREFIX` so discovery keeps them and a
 * request for one reaches that exact model.
 */
export async function listModels(e: ConnEntry, o: { fetch: typeof fetch; signal: AbortSignal; mem: UpstreamMemory }): Promise<unknown> {
  const openai = e.api === "openai";
  const map = openai ? await tierMap(e, o.mem, o.fetch, o.signal) : e.models;
  const seen = new Map<string, string>();
  for (const [tier, id] of Object.entries(map ?? {}) as [Tier, string][]) {
    if (id && !seen.has(id)) seen.set(id, `${TIER_LABEL[tier]} model of ${e.name}`);
  }
  if (openai) for (const id of await providerIds(e, o.fetch, o.signal)) if (!seen.has(id)) seen.set(id, `Served by ${e.name}`);
  const data = [...seen].map(([id, description]) => ({ type: "model", id: VIA_PREFIX + id, display_name: id, description, created_at: "1970-01-01T00:00:00Z" }));
  return { data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null };
}

import type { TierModels } from "../claude/connections.types";
export type { TierModels };

export type Tier = "opus" | "sonnet" | "haiku";

/** "opus" or "haiku" when the requested name contains it, otherwise "sonnet" (covers `[1m]` suffixes and unknown names). */
export function tierOf(model: string): Tier {
  const m = model.toLowerCase();
  if (m.includes("opus")) return "opus";
  if (m.includes("haiku")) return "haiku";
  return "sonnet";
}

/**
 * Prefix of the ids the gateway's `/v1/models` lists: Claude Code's model discovery keeps only ids that contain
 * "claude", so a provider model "gpt-5.5" is offered as "claude-via-gpt-5.5" and requested by that name.
 */
export const VIA_PREFIX = "claude-via-";

/** The provider model for a requested Claude model: a `VIA_PREFIX` name as named, else by tier; unmapped tiers pass the request through. */
export function mapModel(requested: string, map: TierModels | undefined): string {
  if (requested.startsWith(VIA_PREFIX) && requested.length > VIA_PREFIX.length) return requested.slice(VIA_PREFIX.length);
  return map?.[tierOf(requested)] || requested;
}

const NON_CHAT = /embed|tts|whisper|dall-e|image|audio|realtime|moderation|transcribe|search/i;
const SMALL = /mini|nano|flash|lite|haiku|small|fast/i;
const SLOW = /(^|[-_])pro($|[-_])/i;
/** A plain id is a version family without a variant codename, e.g. "gpt-5.5" but not "gpt-6.2-sol". */
const PLAIN = /^(?:[a-z]+-)?\d+(?:\.\d+)?[a-z]?$/i;

function versionOf(id: string): [number, number] {
  // Both "claude-opus-4-5" and "gpt-5.5" are major.minor; a dash separator must not read "4-1" as 4.0.
  const m = id.match(/(\d+)(?:[.-](\d+))?/);
  return m ? [Number(m[1]), Number(m[2] ?? 0)] : [0, 0];
}

function byVersionDesc(a: string, b: string): number {
  const [a1, a2] = versionOf(a);
  const [b1, b2] = versionOf(b);
  return b1 - a1 || b2 - a2;
}

/**
 * Default tier map from a provider's model ids. Drops non-chat ids (embedding, audio, image, ...)
 * and "-pro" ids (too slow or costly for default tiers). Ranks the rest by newest version, then
 * shorter id. opus = the newest big model; sonnet = the newest older big model with a plain id (a
 * stable family such as "gpt-5.5", not a codename variant), else the next older one, else opus;
 * haiku = the newest small model (mini before nano), else sonnet. Unversioned ids rank last.
 */
export function suggestModels(ids: string[]): TierModels {
  const chat = ids.filter((id) => !NON_CHAT.test(id));
  const usable = chat.filter((id) => !SLOW.test(id));
  const pool = usable.length ? usable : chat;
  const rank = (a: string, b: string) => byVersionDesc(a, b) || a.length - b.length || a.localeCompare(b);
  const big = pool.filter((id) => !SMALL.test(id)).sort(rank);
  const small = pool
    .filter((id) => SMALL.test(id))
    .sort((a, b) => byVersionDesc(a, b) || Number(/nano/i.test(a)) - Number(/nano/i.test(b)) || rank(a, b));
  const out: TierModels = {};
  const opus = big[0] ?? small[0];
  if (!opus) return out;
  out.opus = opus;
  const older = big.filter((id) => byVersionDesc(opus, id) < 0);
  const sonnet = older.find((id) => PLAIN.test(id)) ?? older[0] ?? opus;
  out.sonnet = sonnet;
  out.haiku = small[0] ?? sonnet;
  return out;
}

const trimSlash = (s: string) => s.trim().replace(/\/+$/, "");

/** Candidate prefixes that may serve `/models`: the URL as given, then with `/v1` appended. */
export function modelsPrefixes(baseUrl: string): string[] {
  const b = trimSlash(baseUrl);
  return b.endsWith("/v1") ? [b] : [b, `${b}/v1`];
}

export function authHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "x-api-key": token, "anthropic-version": "2023-06-01" };
}

/** The ids of a model list body `{data: [{id}]}`; the OpenAI shape must also say `object: "list"`. */
function idsOf(body: unknown, openai: boolean): string[] | null {
  const b = body as { object?: string; data?: { id?: unknown }[] } | null;
  if (!b || !Array.isArray(b.data) || (openai && b.object !== "list")) return null;
  return b.data.map((d) => d?.id).filter((id): id is string => typeof id === "string");
}

async function getIds(url: string, token: string, openai: boolean, signal: AbortSignal | undefined, f: typeof fetch): Promise<string[] | null> {
  try {
    const res = await f(url, { headers: authHeaders(token), signal });
    return res.ok ? idsOf(await res.json(), openai) : null;
  } catch {
    return null; // unreachable or not JSON: no list here
  }
}

export function fetchModelIds(prefix: string, token: string, signal?: AbortSignal, f: typeof fetch = fetch): Promise<string[] | null> {
  return getIds(`${prefix}/models`, token, true, signal, f);
}

/** Model ids from an Anthropic-type `{root}/v1/models` (`{data: [{type: "model", id}]}`; an OpenAI-shaped list counts too); null when none. */
export function fetchAnthropicModelIds(baseUrl: string, token: string, signal?: AbortSignal, f: typeof fetch = fetch): Promise<string[] | null> {
  return getIds(`${trimSlash(baseUrl).replace(/\/v1$/, "")}/v1/models`, token, false, signal, f);
}

/** Model ids from `{base}/models` (or `{base}/v1/models`). Throws when neither answers with a list. */
export async function listModels(baseUrl: string, token: string, signal?: AbortSignal): Promise<string[]> {
  for (const prefix of modelsPrefixes(baseUrl)) {
    const ids = await fetchModelIds(prefix, token, signal);
    if (ids) return ids;
  }
  throw new Error(`Could not list models at ${trimSlash(baseUrl)}`);
}

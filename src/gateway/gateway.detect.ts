import type { DetectResult } from "../claude/connections.types";
import { fetchAnthropicModelIds, fetchModelIds, modelsPrefixes, authHeaders, suggestModels } from "./gateway.models";

const DEFAULT_TIMEOUT_MS = 5000;

/** Anthropic-style rejection (status 400/401/403 with `type: "error"`) of an empty request: no tokens spent. */
async function speaksAnthropic(base: string, token: string, timeoutMs: number, f: typeof fetch): Promise<boolean> {
  const root = base.replace(/\/v1$/, "");
  try {
    const res = await f(`${root}/v1/messages`, {
      method: "POST",
      headers: { ...authHeaders(token), "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (![400, 401, 403].includes(res.status)) return false;
    const body = (await res.json()) as { type?: string };
    return body?.type === "error";
  } catch {
    return false;
  }
}

/** Tell Anthropic-type from OpenAI-type by an empty POST and model listings, never a real completion. */
export async function detectApi(
  baseUrl: string,
  token: string,
  o: { timeoutMs?: number; fetch?: typeof fetch } = {},
): Promise<DetectResult> {
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const f = o.fetch ?? fetch;
  const base = baseUrl.trim().replace(/\/+$/, "");

  if (await speaksAnthropic(base, token, timeoutMs, f)) {
    // Model names are offered, never suggested: an empty map keeps the direct path (the gateway maps only a saved map).
    const ids = (await fetchAnthropicModelIds(base, token, AbortSignal.timeout(timeoutMs), f)) ?? [];
    const listed = ids.length ? ` (${ids.length} models; pick some only if this provider needs its own model names)` : "";
    return { api: "anthropic", baseUrl: base, models: ids, suggested: {}, message: `Anthropic-type API detected${listed}.` };
  }
  for (const prefix of modelsPrefixes(base)) {
    const ids = await fetchModelIds(prefix, token, AbortSignal.timeout(timeoutMs), f);
    if (ids) {
      return {
        api: "openai",
        baseUrl: prefix,
        models: ids,
        suggested: suggestModels(ids),
        message: `OpenAI-type API detected (${ids.length} models).`,
      };
    }
  }
  return { api: null, baseUrl: base, models: [], suggested: {}, message: "Could not tell the API type; choose it." };
}

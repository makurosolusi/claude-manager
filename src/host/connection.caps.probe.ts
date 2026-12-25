import { logAiCall } from "../claude/claude.oneshot.ts";
import { authHeaders, type Tier } from "../gateway/gateway.models.ts";
import { capKey, mappedModel, readCaps, staticVision, type CapRecord, type CapsStore } from "./connection.caps.ts";
import type { ConnectionsPort } from "./connections.port.ts";

// The one cheap way to learn a provider's vision support (plan §12.3): first the free models-list metadata (capabilities
// or input_modalities), else one tiny image probe per entry and tier — an 8×8 red PNG asked "one word: colour?", max
// 5 tokens. The answer decides; a 400 means no vision, network/429/5xx give null (unknown, counts as capable, retried
// later). A probe only runs on a new cap key (a new token or changed map) or after CAPS_RETRY_MS on an inconclusive one.

/** How long an inconclusive (null) answer holds before it is probed again; a loop is never probed into. */
export const CAPS_RETRY_MS = 60 * 60 * 1000;
/** Cap on one entry's probe pass (metadata + tiny image), so a hung provider cannot hold the pass or stack probes. */
export const CAPS_PROBE_TIMEOUT_MS = 5_000;
const TIERS: readonly Tier[] = ["opus", "sonnet", "haiku"];
const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC"; // 8×8 red PNG
const trimSlash = (s: string) => s.trim().replace(/\/+$/, "");
const root = (baseUrl: string) => trimSlash(baseUrl).replace(/\/v1$/, "");

/** `true`/`false` for the flag values the models list uses, else null (say nothing rather than misread). */
const flag = (v: unknown): boolean | null =>
  v === true || v === "true" || v === "enabled" || v === "available" ? true
    : v === false || v === "false" || v === "disabled" || v === "unavailable" ? false : null;

/** The vision answer of `model` in a models-list body, from `input_modalities` first, then `capabilities`. */
function listVision(body: unknown, model: string): boolean | null {
  const b = body as { data?: { id?: unknown; capabilities?: unknown; input_modalities?: unknown }[] } | null;
  const m = b?.data?.find((d) => d.id === model);
  if (!m) return null;
  if (Array.isArray(m.input_modalities)) return m.input_modalities.includes("image");
  const caps = m.capabilities as Record<string, unknown> | undefined;
  if (!caps) return null;
  const direct = flag(caps.vision);
  if (direct !== null) return direct;
  if (caps.vision && typeof caps.vision === "object") { // `{ vision: { enabled|available } }`
    const inner = flag((caps.vision as Record<string, unknown>).enabled ?? (caps.vision as Record<string, unknown>).available);
    if (inner !== null) return inner;
  }
  if (Array.isArray(caps.input_modalities)) return caps.input_modalities.includes("image");
  return null; // an unrecognized shape says nothing: unknown, which counts as capable
}

/** Free models-list metadata (Anthropic `/v1/models`); null when the list or the model is missing or unreachable. */
export async function metadataVision(baseUrl: string, token: string, model: string, f: typeof fetch, signal?: AbortSignal): Promise<boolean | null> {
  try {
    const res = await f(`${root(baseUrl)}/v1/models`, { headers: authHeaders(token), signal });
    if (!res.ok) return null;
    return listVision(await res.json(), model);
  } catch {
    return null;
  }
}

/**
 * One tiny image probe to `{base}/v1/messages`: "red"/"merah" = vision, a 400 = none, network/429/5xx = unknown (null).
 * It is a model call, so it goes on the work log: a 2xx and a 400 are "ok" (both answer the question), everything else is a failure.
 */
export async function probeVision(baseUrl: string, token: string, model: string, f: typeof fetch, signal?: AbortSignal): Promise<boolean | null> {
  const ended = logAiCall("vision_check", model, CAPS_PROBE_TIMEOUT_MS);
  let res: Response;
  try {
    res = await f(`${root(baseUrl)}/v1/messages`, {
      method: "POST",
      headers: { ...authHeaders(token), "content-type": "application/json" },
      body: JSON.stringify({
        model,
        max_tokens: 5,
        messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: TINY_PNG } }, { type: "text", text: "one word: colour?" }] }],
      }),
      signal,
    });
  } catch {
    ended({ why: signal?.aborted ? "timeout" : "other", costUsd: null }); // the category only: the error can quote the URL
    return null;
  }
  const why = res.ok || res.status === 400 ? null : res.status === 429 ? "limit" : res.status === 401 || res.status === 403 ? "signin" : "other";
  ended({ why, costUsd: null });
  try {
    if (res.status === 400) return false;
    if (!res.ok) return null;
    const body = (await res.json()) as { content?: { text?: string }[] };
    const text = body.content?.map((c) => c.text ?? "").join(" ") ?? "";
    return /red|merah/i.test(text);
  } catch {
    return null;
  }
}

export interface CapsProbeOpts {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  now?: () => number;
  log?: (line: string) => void;
  /** Cap on one entry's probes; defaults to CAPS_PROBE_TIMEOUT_MS. */
  timeoutMs?: number;
}

/** Runs `run` with a signal aborted on `signal` or after `ms`; a call that hangs (even one ignoring the signal) gives null at the deadline. */
async function boundedProbe<T>(ms: number, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T | null>): Promise<T | null> {
  if (ms <= 0 || signal?.aborted) return null;
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const deadline = new Promise<null>((resolve) => ctrl.signal.addEventListener("abort", () => resolve(null), { once: true }));
  const timer = setTimeout(abort, ms);
  try {
    return await Promise.race([run(ctrl.signal), deadline]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** The entry's env (base URL and token) resolved for the probe; `port.env` is `routeEnv` on the host. */
const envOf = (port: ConnectionsPort, e: Parameters<ConnectionsPort["env"]>[1]) => {
  const env = port.env({}, e);
  return { baseUrl: env.ANTHROPIC_BASE_URL, token: env.ANTHROPIC_AUTH_TOKEN };
};

async function resolve(baseUrl: string | undefined, token: string | undefined, model: string, f: typeof fetch, signal?: AbortSignal): Promise<boolean | null> {
  if (!baseUrl || !token) return null;
  const meta = await metadataVision(baseUrl, token, model, f, signal);
  return meta !== null ? meta : probeVision(baseUrl, token, model, f, signal);
}

/**
 * One pass over the entries: probes each entry and tier whose cap is unknown (absent, or null for CAPS_RETRY_MS). Static
 * entries and entries without a map are never called. At most one probe per entry and tier per token/map change; the
 * caller runs this only after a recheck or a self-test went through.
 */
export async function refreshCaps(port: ConnectionsPort, store: CapsStore, o: CapsProbeOpts = {}): Promise<void> {
  const f = o.fetch ?? fetch;
  const state = readCaps(store, o.log);
  const now = o.now?.() ?? Date.now();
  const timeoutMs = o.timeoutMs ?? CAPS_PROBE_TIMEOUT_MS;
  const probing = inFlight(store);
  const updates: Record<string, CapRecord> = {};
  for (const e of port.list().entries) {
    if (e.paused || staticVision(e) !== null) continue; // paused: never called; else the static rule already said
    if (probing.has(e.id)) continue; // a pass for this entry is still running: a recheck ok must not stack another
    probing.add(e.id);
    try {
      const deadline = Date.now() + timeoutMs; // one bound for the whole entry, not per tier
      for (const tier of TIERS) {
        const model = mappedModel(e, tier);
        if (!model) continue;
        const key = capKey(e, port.fp(e), tier, model);
        const rec = state.caps[key];
        if (rec && (rec.vision !== null || now - rec.at < CAPS_RETRY_MS)) continue;
        try {
          const { baseUrl, token } = envOf(port, e);
          updates[key] = { vision: await boundedProbe(deadline - Date.now(), o.signal, (signal) => resolve(baseUrl, token, model, f, signal)), at: now };
        } catch (err) {
          o.log?.(`connection ${e.id}: vision check failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } finally {
      probing.delete(e.id);
    }
  }
  if (Object.keys(updates).length) {
    const latest = readCaps(store, o.log); // merge into what other passes saved meanwhile
    store.save({ version: 1, caps: { ...latest.caps, ...updates } });
  }
}

/** Entry ids with a caps probe running, per store (WeakMap: no global leak, tests with their own store stay apart). */
const inFlightByStore = new WeakMap<CapsStore, Set<string>>();
function inFlight(store: CapsStore): Set<string> {
  let s = inFlightByStore.get(store);
  if (!s) inFlightByStore.set(store, (s = new Set()));
  return s;
}

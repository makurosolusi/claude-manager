import type { ConnEntry } from "../claude/connections.types.ts";
import { authHeaders, modelsPrefixes } from "../gateway/gateway.models.ts";
import { readJsonCapped } from "../speech/speech.http.ts";
import { readClaudeCodeCosts, type SourceModel, type SourceResult } from "./models.catalog.ts";

// The live model lists the catalog merges. Each source answers within SOURCE_TIMEOUT_MS and SOURCE_MAX_BYTES or counts
// as failed (null). A token goes only to its own connection's base URL, and a subscription OAuth token is never sent.

export const SOURCE_TIMEOUT_MS = 8_000;
export const SOURCE_MAX_BYTES = 4_000_000;
/** OpenRouter's public model list (no key needed). */
export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
/** Page size and page cap for Anthropic's `/v1/models`. */
const ANTHROPIC_PAGE = 1000;
const ANTHROPIC_MAX_PAGES = 20;
/** Claude subscription OAuth tokens: `/v1/models` with one is undocumented, so they are never sent. */
const OAUTH_TOKEN_PREFIX = "sk-ant-oat";

export interface SourceDeps {
  fetch?: typeof fetch;
  /** Override of OPENROUTER_MODELS_URL (tests). */
  openRouterUrl?: string;
  /** Override of Claude Code's cost cache reader (tests). */
  claudeCodeCosts?: () => Record<string, { inputTokens?: number; outputTokens?: number }> | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const isoOrNull = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const trimSlash = (s: string) => s.trim().replace(/\/+$/, "");

export const isOAuthToken = (token: string) => token.trim().startsWith(OAUTH_TOKEN_PREFIX);

/** What a fetcher found out besides its list: why it failed, and whether an Anthropic-type answer is Anthropic's own list. */
export interface FetchNote { why?: string; anthropicOwn?: boolean }

/** Anthropic's own API host; a connection there always counts as Anthropic. */
const ANTHROPIC_HOST = "api.anthropic.com";

async function getJson(url: string, headers: Record<string, string>, d: SourceDeps, note: FetchNote = {}): Promise<unknown> {
  try {
    const res = await (d.fetch ?? fetch)(url, { headers, signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS) });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      note.why = `HTTP ${res.status}`;
      return null;
    }
    const body = await readJsonCapped(res, SOURCE_MAX_BYTES);
    if (body === null) note.why = "unreadable, not JSON or too big";
    return body;
  } catch (err) {
    // Unreachable, timed out or refused: this source failed this run. Only the error's class, never remote text.
    note.why = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError") ? `no answer in ${SOURCE_TIMEOUT_MS / 1000} s` : "unreachable";
    return null;
  }
}

const notList = (note: FetchNote) => {
  note.why = "answer is not a model list";
  return null;
};

/** Anthropic `lifecycle` is a word or `{status|state}`; null when absent. */
function lifecycleOf(v: unknown): string | null {
  if (typeof v === "string") return v.toLowerCase();
  return isObj(v) ? (str(v.status) ?? str(v.state))?.toLowerCase() ?? null : null;
}

/**
 * All pages of an Anthropic-type `{root}/v1/models`; null on any failed page. `note.anthropicOwn` = every item is one of
 * Anthropic's own model objects (`type: "model"`), as Anthropic and a pass-through proxy to it answer; another vendor's
 * Anthropic-compatible endpoint (an OpenAI-shaped list) does not.
 */
export async function fetchAnthropic(baseUrl: string, token: string, d: SourceDeps = {}, note: FetchNote = {}): Promise<SourceModel[] | null> {
  if (isOAuthToken(token)) return null;
  const root = `${trimSlash(baseUrl).replace(/\/v1$/, "")}/v1/models?limit=${ANTHROPIC_PAGE}`;
  const out: SourceModel[] = [];
  let after: string | null = null;
  note.anthropicOwn = true;
  for (let page = 0; page < ANTHROPIC_MAX_PAGES; page++) {
    const body = await getJson(after ? `${root}&after_id=${encodeURIComponent(after)}` : root, authHeaders(token), d, note);
    if (body === null) return null;
    if (!isObj(body) || !Array.isArray(body.data)) return notList(note);
    for (const m of body.data) {
      const id = isObj(m) ? str(m.id) : null;
      if (!id || !isObj(m)) continue;
      if (m.type !== "model") note.anthropicOwn = false;
      out.push({ id, display_name: str(m.display_name), created_at: isoOrNull(m.created_at), lifecycle: lifecycleOf(m.lifecycle) });
    }
    after = body.has_more === true ? str(body.last_id) : null;
    if (!after) return out;
  }
  return out;
}

/** An OpenAI-type `{base}/models` (or `{base}/v1/models`); null when neither answers with a list. */
export async function fetchOpenAI(baseUrl: string, token: string, d: SourceDeps = {}, note: FetchNote = {}): Promise<SourceModel[] | null> {
  if (isOAuthToken(token)) return null;
  for (const prefix of modelsPrefixes(baseUrl)) {
    const body = await getJson(`${prefix}/models`, authHeaders(token), d, note);
    if (body !== null && !(isObj(body) && body.object === "list" && Array.isArray(body.data))) notList(note);
    if (!isObj(body) || body.object !== "list" || !Array.isArray(body.data)) continue;
    const ids = body.data.map((m) => (isObj(m) ? str(m.id) : null)).filter((id): id is string => !!id);
    return ids.map((id) => ({ id, display_name: null, created_at: null, lifecycle: null }));
  }
  return null;
}

/** "anthropic/claude-opus-5.6" → "claude-opus-5-6"; null for other vendors and `:variant` ids. */
export function openRouterId(raw: string): string | null {
  const m = /^anthropic\/(claude-[a-z0-9.-]+)$/.exec(raw.trim().toLowerCase());
  return m ? m[1]!.replace(/\./g, "-") : null;
}

/** OpenRouter's public list, Anthropic models only; prices USD/token → USD/MTok. */
export async function fetchOpenRouter(d: SourceDeps = {}, note: FetchNote = {}): Promise<SourceModel[] | null> {
  const body = await getJson(d.openRouterUrl ?? OPENROUTER_MODELS_URL, {}, d, note);
  if (body === null) return null;
  if (!isObj(body) || !Array.isArray(body.data)) return notList(note);
  const out: SourceModel[] = [];
  for (const m of body.data) {
    const id = isObj(m) && typeof m.id === "string" ? openRouterId(m.id) : null;
    if (!id || !isObj(m)) continue;
    const p = isObj(m.pricing) ? m.pricing : {};
    const pin = Number(p.prompt), pout = Number(p.completion);
    const created = typeof m.created === "number" && m.created > 0 ? new Date(m.created * 1000).toISOString() : null;
    out.push({
      id,
      display_name: str(m.name)?.replace(/^Anthropic:\s*/, "") ?? null,
      created_at: created,
      lifecycle: null,
      ...(Number.isFinite(pin) && Number.isFinite(pout) && pin >= 0 && pout >= 0 && typeof p.prompt === "string" ? { price: { in: pin * 1e6, out: pout * 1e6 } } : {}),
    });
  }
  return out;
}

/** Claude Code's cost cache: the ids it knows with their rates; null when absent. */
export function readClaudeCode(d: SourceDeps = {}): SourceModel[] | null {
  const costs = (d.claudeCodeCosts ?? readClaudeCodeCosts)();
  if (!costs) return null;
  return Object.entries(costs).map(([id, r]) => ({
    id,
    display_name: null,
    created_at: null,
    lifecycle: null,
    ...(typeof r?.inputTokens === "number" && typeof r?.outputTokens === "number" ? { price: { in: r.inputTokens, out: r.outputTokens } } : {}),
  }));
}

const BUILT_IN = new Set(["openrouter", "claude-code"]);
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
};
const withWhy = (r: SourceResult, note: FetchNote): SourceResult => (r.models === null && note.why ? { ...r, why: note.why } : r);

/** One token connection, reported under its own name. An Anthropic-type one counts as "anthropic" only for Anthropic's own list. */
async function connectionSource(e: ConnEntry, d: SourceDeps): Promise<SourceResult> {
  const id = { key: `conn:${e.id}`, label: BUILT_IN.has(e.name.trim().toLowerCase()) ? `${e.name} (connection)` : e.name };
  const note: FetchNote = {};
  if (e.api === "openai") return withWhy({ name: "openai", ...id, models: await fetchOpenAI(e.baseUrl!, e.token!, d, note) }, note);
  const models = await fetchAnthropic(e.baseUrl!, e.token!, d, note);
  const own = hostOf(e.baseUrl!) === ANTHROPIC_HOST || note.anthropicOwn === true;
  return withWhy({ name: own ? "anthropic" : "connection", ...id, models }, note);
}

/**
 * Every source once: each token connection (Anthropic or OpenAI type) under its own name, OpenRouter and Claude Code's
 * cache (absent = nothing to read, not a failure). Login entries send nothing.
 */
export async function collectSources(entries: readonly ConnEntry[], d: SourceDeps = {}): Promise<SourceResult[]> {
  const tokens = entries.filter((e) => e.kind === "token" && e.baseUrl && e.token && !isOAuthToken(e.token));
  const orNote: FetchNote = {};
  const lists = await Promise.all([
    ...tokens.map((e) => connectionSource(e, d)),
    fetchOpenRouter(d, orNote).then((models): SourceResult => withWhy({ name: "openrouter", models }, orNote)),
  ]);
  const cc = readClaudeCode(d);
  return [...lists, cc ? { name: "claude-code", models: cc } : { name: "claude-code", models: [], absent: true }];
}

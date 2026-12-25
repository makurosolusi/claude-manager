import { MIN_WINDOW } from "./gateway.limits.ts";
import type {
  AnthropicErrorBody,
  AnthropicErrorType,
  AnthropicMessage,
  AnthropicOutBlock,
  AnthropicStopReason,
  AnthropicUsage,
  OpenAIChatResponse,
  OpenAIUsage,
} from "./gateway.types.ts";

// OpenAI chat/completions answer -> Anthropic message, and upstream failures -> Anthropic errors (plan §4 "Response"
// and "Error mapping"). Pure: no I/O, no logging; upstream error text is never copied into an answer.

/** `anthropicError` status for "the upstream could not be reached" (fetch failed, DNS, refused). */
export const NETWORK_FAILURE = 0;
const BILLING_CODE = /insufficient_quota|billing/i;
const ID_HEX = 24;
const CONTEXT_CODE = /context_length_exceeded|context_window_exceeded|string_above_max_length/i;
const QUOTA_CODE = /insufficient_quota/i;
/** A quota message that is plainly about one request's size, not the account's balance. */
const QUOTA_SIZE_TEXT = /too large|size limit|per[ -]request/i;
/** A quota message naming tokens: a request too big, or a token allowance used up for now. */
const QUOTA_TOKEN_TEXT = /\btokens?\b/i;
const CONTEXT_TEXT = /context[ _]length|context window|maximum context|prompt is too long|too many (input )?tokens|input (is )?too long|reduce the length/i;
/**
 * Claude Code's reactive compaction keys on Anthropic's "prompt is too long" wording; the `capability_rejected` token
 * is the stable form the gateway protocol doc names for rewritten upstream errors.
 */
const PROMPT_TOO_LONG = "prompt is too long: the OpenAI-type upstream rejected the request as over its context window (capability_rejected: prompt_too_long)";

/** The "prompt is too long" answer for a request refused before it is sent. */
export function promptTooLong(): Response {
  return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: PROMPT_TOO_LONG } }), { status: 400, headers: { "content-type": "application/json" } });
}

export interface FromOpenAIOptions {
  /** The provider model that served the call; the answer names it. */
  model: string;
  /** Safe tool name -> original, from `toOpenAI`. */
  toolNames: Map<string, string>;
}

/** `msg_…` / `toolu_…` style ids. */
export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, ID_HEX)}`;
}

export function stopReasonOf(finish: string | null | undefined): AnthropicStopReason {
  switch (finish) {
    case "length":
      return "max_tokens";
    case "tool_calls":
    case "function_call":
      return "tool_use";
    case "content_filter":
      return "refusal";
    default:
      return "end_turn";
  }
}

export function usageOf(u: OpenAIUsage | null | undefined): AnthropicUsage {
  const cached = u?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    input_tokens: Math.max(0, (u?.prompt_tokens ?? 0) - cached),
    output_tokens: u?.completion_tokens ?? 0,
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: 0,
  };
}

/** A tool call's arguments as an object: `{}` when empty, `{_raw: <string>}` when not a JSON object. */
export function toolInputOf(raw: string | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // Not JSON: handed back raw below so the model sees what it sent.
  }
  return { _raw: raw };
}

export function originalToolName(name: string, toolNames: Map<string, string>): string {
  return toolNames.get(name) ?? name;
}

/** Translates a non-streamed chat/completions answer into an Anthropic message. */
export function fromOpenAI(res: OpenAIChatResponse, o: FromOpenAIOptions): AnthropicMessage {
  const choice = res.choices?.[0];
  const msg = choice?.message;
  const content: AnthropicOutBlock[] = [];
  if (typeof msg?.content === "string" && msg.content) content.push({ type: "text", text: msg.content });
  const calls = [...(msg?.tool_calls ?? [])];
  if (msg?.function_call) calls.push({ function: msg.function_call });
  for (const c of calls) {
    content.push({
      type: "tool_use",
      id: c.id || newId("toolu"),
      name: originalToolName(c.function?.name ?? "", o.toolNames),
      input: toolInputOf(c.function?.arguments),
    });
  }
  return {
    id: newId("msg"),
    type: "message",
    role: "assistant",
    model: o.model,
    content,
    stop_reason: stopReasonOf(choice?.finish_reason),
    stop_sequence: null,
    usage: usageOf(res.usage),
  };
}

/** An upstream error body's fields; read only to classify the failure, never copied into an answer. */
export interface UpstreamError { code?: string; type?: string; message?: string }

/** What is known about a refused request: its estimated real size, and the largest the provider has accepted. */
export interface SizeEvidence { tokens: number; okTokens: number | null }

const isQuota = (u: UpstreamError | null) => QUOTA_CODE.test(u?.code ?? "") || QUOTA_CODE.test(u?.type ?? "");

/**
 * The request was too big for the upstream; Claude Code compacts on Anthropic's "prompt is too long" text.
 * - Any 413: the body was over the upstream's size limit, whatever its code says.
 * - A 400/422 whose code or message names the context window.
 * - A 429 `insufficient_quota` naming one request's size ("too large", "size limit", "per request"): some proxies answer
 *   an oversized request this way. One that only names tokens ("limit: key/tokens") may be a used-up allowance, so it
 *   counts only for a request bigger than anything accepted before and at least MIN_WINDOW.
 * Upstream text is only read for this decision; it is never forwarded.
 */
export function contextExceeded(status: number, upstream: UpstreamError | null, size?: SizeEvidence): boolean {
  if (status === 413) return true;
  if (status === 429) {
    if (!isQuota(upstream)) return false;
    const text = upstream?.message ?? "";
    if (QUOTA_SIZE_TEXT.test(text)) return true;
    return QUOTA_TOKEN_TEXT.test(text) && !!size && size.tokens >= MIN_WINDOW && size.tokens > (size.okTokens ?? 0);
  }
  if (status !== 400 && status !== 422) return false;
  return CONTEXT_CODE.test(upstream?.code ?? "") || CONTEXT_CODE.test(upstream?.type ?? "") || CONTEXT_TEXT.test(upstream?.message ?? "");
}

function mapped(status: number, upstream: UpstreamError | null): { status: number; type: AnthropicErrorType } {
  const billing = BILLING_CODE.test(upstream?.code ?? "") || BILLING_CODE.test(upstream?.type ?? "");
  if (status === 401) return { status, type: "authentication_error" };
  if (status === 403) return { status, type: "permission_error" };
  // A token quota that is not about this request's size passes with time: Claude Code retries it.
  if (status === 429 && isQuota(upstream) && QUOTA_TOKEN_TEXT.test(upstream?.message ?? "")) return { status, type: "rate_limit_error" };
  if (status === 402 || (status === 429 && billing)) return { status: 402, type: "billing_error" };
  if (status === 429) return { status, type: "rate_limit_error" };
  if (status === 404) return { status, type: "not_found_error" };
  if (status === 503 || status === 529) return { status: 529, type: "overloaded_error" };
  if (status === 500 || status === 502 || status === 504) return { status, type: "api_error" };
  if (status >= 400 && status < 500) return { status: 400, type: "invalid_request_error" };
  if (status >= 500 && status < 600) return { status: 500, type: "api_error" };
  return { status: 502, type: "api_error" };
}

/**
 * The Anthropic error for an upstream failure: `status` is the upstream HTTP status, or `NETWORK_FAILURE` when the
 * call never got an answer. `retryAfter` is the upstream `retry-after` header, copied on a 429 only.
 * The message is fixed text; upstream error text is never forwarded. `sizeRefusal` says the answer is "prompt is too
 * long"; `learnable` that it is certain enough to store: a quota naming only tokens may be a used-up allowance.
 */
export function anthropicError(
  status: number,
  upstream: UpstreamError | null,
  retryAfter?: string | null,
  size?: SizeEvidence,
): { status: number; body: AnthropicErrorBody; headers: Record<string, string>; sizeRefusal: boolean; learnable: boolean } {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (contextExceeded(status, upstream, size)) {
    const learnable = status !== 429 || QUOTA_SIZE_TEXT.test(upstream?.message ?? "");
    return { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: PROMPT_TOO_LONG } }, headers, sizeRefusal: true, learnable };
  }
  const m = mapped(status, upstream);
  const message =
    status === NETWORK_FAILURE ? "OpenAI-type upstream could not be reached" : `OpenAI-type upstream answered ${status}`;
  if (m.status === 429 && retryAfter) headers["retry-after"] = retryAfter;
  return { status: m.status, body: { type: "error", error: { type: m.type, message } }, headers, sizeRefusal: false, learnable: false };
}

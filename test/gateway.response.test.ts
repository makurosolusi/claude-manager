import { describe, expect, test } from "bun:test";
import { NETWORK_FAILURE, anthropicError, fromOpenAI } from "../src/gateway/gateway.response.ts";

const O = { model: "claude-sonnet-5", toolNames: new Map<string, string>() };

describe("fromOpenAI", () => {
  test("text and tool calls become blocks; ids and model are Anthropic-style", () => {
    const m = fromOpenAI(
      {
        id: "chatcmpl-1",
        choices: [
          {
            message: {
              content: "Sure.",
              tool_calls: [
                { id: "call_1", function: { name: "Read", arguments: '{"path":"a"}' } },
                { function: { name: "Bash", arguments: "not json" } },
                { id: "call_3", function: { name: "Glob", arguments: "" } },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      },
      O,
    );
    expect(m.id).toMatch(/^msg_[0-9a-f]{24}$/);
    expect(m).toMatchObject({ type: "message", role: "assistant", model: "claude-sonnet-5", stop_reason: "tool_use", stop_sequence: null });
    expect(m.content[0]).toEqual({ type: "text", text: "Sure." });
    expect(m.content[1]).toEqual({ type: "tool_use", id: "call_1", name: "Read", input: { path: "a" } });
    expect(m.content[2]).toMatchObject({ type: "tool_use", name: "Bash", input: { _raw: "not json" } });
    expect((m.content[2] as { id: string }).id).toMatch(/^toolu_[0-9a-f]{24}$/);
    expect(m.content[3]).toMatchObject({ id: "call_3", input: {} });
  });

  test.each([
    ["stop", "end_turn"],
    ["length", "max_tokens"],
    ["tool_calls", "tool_use"],
    ["function_call", "tool_use"],
    ["content_filter", "refusal"],
    [null, "end_turn"],
  ])("finish_reason %p -> %p", (finish, want) => {
    expect(fromOpenAI({ choices: [{ message: { content: "x" }, finish_reason: finish }] }, O).stop_reason).toBe(want as never);
  });

  test("usage subtracts cached tokens from input", () => {
    const m = fromOpenAI(
      {
        choices: [{ message: { content: "x" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 800 } },
      },
      O,
    );
    expect(m.usage).toEqual({ input_tokens: 200, output_tokens: 50, cache_read_input_tokens: 800, cache_creation_input_tokens: 0 });
  });

  test("missing usage and choices give zeros and no content", () => {
    const m = fromOpenAI({}, O);
    expect(m.content).toEqual([]);
    expect(m.usage.input_tokens).toBe(0);
    expect(m.stop_reason).toBe("end_turn");
  });
});

describe("anthropicError", () => {
  test.each([
    [401, null, 401, "authentication_error"],
    [403, null, 403, "permission_error"],
    [429, { code: "insufficient_quota" }, 402, "billing_error"],
    [429, { type: "billing_hard_limit_reached" }, 402, "billing_error"],
    [402, null, 402, "billing_error"],
    [429, { code: "rate_limit_exceeded" }, 429, "rate_limit_error"],
    [404, null, 404, "not_found_error"],
    [400, null, 400, "invalid_request_error"],
    [422, null, 400, "invalid_request_error"],
    [500, null, 500, "api_error"],
    [502, null, 502, "api_error"],
    [504, null, 504, "api_error"],
    [503, null, 529, "overloaded_error"],
    [529, null, 529, "overloaded_error"],
    [NETWORK_FAILURE, null, 502, "api_error"],
  ])("upstream %p %o -> %p %p", (status, upstream, want, type) => {
    const e = anthropicError(status, upstream, "7");
    expect(e.status).toBe(want);
    expect(e.body).toEqual({ type: "error", error: { type: type as never, message: expect.stringContaining("OpenAI-type upstream") } });
    expect(e.headers["content-type"]).toBe("application/json");
    expect(e.headers["retry-after"]).toBe(want === 429 ? "7" : (undefined as never));
  });

  test("the message is fixed text, never upstream detail", () => {
    expect(anthropicError(401, { code: "invalid_api_key", type: "sk-leak" }).body.error.message).toBe("OpenAI-type upstream answered 401");
    expect(anthropicError(NETWORK_FAILURE, null).body.error.message).toBe("OpenAI-type upstream could not be reached");
  });

  test.each([
    [400, { code: "context_length_exceeded", message: "x" }],
    [400, { type: "invalid_request_error", message: "This model's maximum context length is 128000 tokens. Please reduce the length of the messages." }],
    [413, { message: "Input is too long for the requested model" }],
    [413, { code: "payload_too_large", type: "invalid_request_error", message: "Body exceeds the size limit" }],
    [413, null],
    [429, { type: "insufficient_quota", message: "Request too large for this key" }],
    [422, { message: "prompt is too long: 300000 tokens" }],
  ])("context overflow %p %o -> 400 'prompt is too long'", (status, upstream) => {
    const e = anthropicError(status, upstream);
    expect(e.status).toBe(400);
    expect(e.body.error.type).toBe("invalid_request_error");
    expect(e.body.error.message).toStartWith("prompt is too long");
    expect(e.body.error.message).not.toContain("128000");
  });

  test("a context-like message on a non-client status is not a context overflow", () => {
    expect(anthropicError(500, { message: "maximum context length" }).body.error.message).toBe("OpenAI-type upstream answered 500");
    expect(anthropicError(400, { message: "bad tool schema" }).body.error.message).toBe("OpenAI-type upstream answered 400");
  });

  test("a quota or 402 failure that is not about request size stays billing", () => {
    const billing = anthropicError(429, { code: "insufficient_quota", message: "You exceeded your current quota, please check your plan and billing details." });
    expect(billing.status).toBe(402);
    expect(billing.body.error.type).toBe("billing_error");
    expect(anthropicError(402, { message: "too many tokens" }).body.error.type).toBe("billing_error");
    expect(anthropicError(429, { code: "rate_limit_exceeded", message: "tokens per min" }).body.error.type).toBe("rate_limit_error");
  });

  const keyTokens = { code: "insufficient_quota", message: "You exceeded your current quota (limit: key/tokens)" };

  test.each([
    ["no size evidence", undefined],
    ["a small request", { tokens: 27_000, okTokens: null }],
    ["a size already accepted", { tokens: 150_000, okTokens: 200_000 }],
  ])("a token quota with %s is a passing rate limit", (_name, size) => {
    const e = anthropicError(429, keyTokens, "7", size);
    expect(e).toMatchObject({ status: 429, sizeRefusal: false, body: { error: { type: "rate_limit_error" } } });
    expect(e.headers["retry-after"]).toBe("7");
  });

  test("a token quota on a request bigger than any accepted one and at least 100k is a size refusal", () => {
    for (const okTokens of [null, 82_000]) {
      const e = anthropicError(429, keyTokens, null, { tokens: 100_000, okTokens });
      expect(e).toMatchObject({ status: 400, sizeRefusal: true, learnable: false });
      expect(e.body.error.message).toStartWith("prompt is too long");
    }
  });

  test.each([
    [413, null],
    [400, { code: "context_length_exceeded" }],
    [429, { code: "insufficient_quota", message: "Token count over the per-request size limit" }],
  ])("an explicit size refusal %p %o is learnable", (status, upstream) => {
    expect(anthropicError(status, upstream)).toMatchObject({ sizeRefusal: true, learnable: true });
  });

  test("429 without retry-after sends no header", () => {
    expect(anthropicError(429, null).headers["retry-after"]).toBeUndefined();
  });
});

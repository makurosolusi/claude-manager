import { describe, expect, test } from "bun:test";
import { toOpenAI } from "../src/gateway/gateway.request.ts";
import { fromOpenAI } from "../src/gateway/gateway.response.ts";
import type { AnthropicRequest, AnthropicToolChoice, OpenAIToolChoice } from "../src/gateway/gateway.types.ts";

const MODEL = "gpt-test";

function req(extra: Partial<AnthropicRequest>): AnthropicRequest {
  return { model: "claude-opus-5-5", max_tokens: 100, messages: [{ role: "user", content: "hi" }], ...extra };
}

describe("toOpenAI messages", () => {
  test("system blocks become one system message without cache_control", () => {
    const { req: r } = toOpenAI(
      req({ system: [{ type: "text", text: "A", cache_control: { type: "ephemeral" } }, { type: "text", text: "B" }] }),
      { model: MODEL },
    );
    expect(r.model).toBe(MODEL);
    expect(r.messages[0]).toEqual({ role: "system", content: "A\n\nB" });
    expect(JSON.stringify(r)).not.toContain("cache_control");
  });

  test("tool results follow the assistant's tool calls, before the user's text in the same turn", () => {
    const { req: r } = toOpenAI(
      req({
        messages: [
          { role: "user", content: "read it" },
          {
            role: "assistant",
            content: [
              { type: "thinking" },
              { type: "text", text: "Reading." },
              { type: "tool_use", id: "toolu_1", name: "Read", input: { path: "a" } },
              { type: "tool_use", id: "toolu_2", name: "Read", input: { path: "b" } },
            ],
          },
          {
            role: "user",
            content: [
              { type: "text", text: "and then?" },
              { type: "tool_result", tool_use_id: "toolu_1", content: "A body" },
              {
                type: "tool_result",
                tool_use_id: "toolu_2",
                content: [
                  { type: "text", text: "B1" },
                  { type: "image", source: { type: "base64", media_type: "image/png", data: "xx" } },
                  { type: "text", text: "B2" },
                ],
              },
            ],
          },
        ],
      }),
      { model: MODEL },
    );
    expect(r.messages).toEqual([
      { role: "user", content: "read it" },
      {
        role: "assistant",
        content: "Reading.",
        tool_calls: [
          { id: "toolu_1", type: "function", function: { name: "Read", arguments: '{"path":"a"}' } },
          { id: "toolu_2", type: "function", function: { name: "Read", arguments: '{"path":"b"}' } },
        ],
      },
      { role: "tool", tool_call_id: "toolu_1", content: "A body" },
      { role: "tool", tool_call_id: "toolu_2", content: "B1\n[image omitted]\nB2" },
      { role: "user", content: "and then?" },
    ]);
  });

  test("assistant with only tool calls has null content; thinking-only turns are dropped", () => {
    const { req: r } = toOpenAI(
      req({
        messages: [
          { role: "assistant", content: [{ type: "redacted_thinking" }] },
          { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Bash", input: {} }] },
        ],
      }),
      { model: MODEL },
    );
    expect(r.messages).toEqual([
      { role: "assistant", content: null, tool_calls: [{ id: "t", type: "function", function: { name: "Bash", arguments: "{}" } }] },
    ]);
  });

  test("base64 and url images become image_url parts; documents become text", () => {
    const { req: r } = toOpenAI(
      req({
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "look" },
              { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } },
              { type: "image", source: { type: "url", url: "https://example.test/a.png" } },
              { type: "document", source: {} },
            ],
          },
        ],
      }),
      { model: MODEL },
    );
    expect(r.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } },
          { type: "image_url", image_url: { url: "https://example.test/a.png" } },
          { type: "text", text: "[document omitted]" },
        ],
      },
    ]);
  });
});

describe("toOpenAI tools", () => {
  const longName = `mcp__server__${"x".repeat(70)}`;

  test("custom tools map to functions; server tools are dropped", () => {
    const { req: r } = toOpenAI(
      req({
        tools: [
          { name: "Read", description: "reads", input_schema: { type: "object", properties: {} } },
          { type: "web_search_20250305", name: "web_search" },
        ],
      }),
      { model: MODEL },
    );
    expect(r.tools).toEqual([
      { type: "function", function: { name: "Read", description: "reads", parameters: { type: "object", properties: {} } } },
    ]);
  });

  test("long or invalid names are hashed and round-trip through the answer", () => {
    const { req: r, toolNames } = toOpenAI(
      req({
        tools: [{ name: longName, input_schema: { type: "object" } }, { name: "a.b", input_schema: { type: "object" } }],
        messages: [{ role: "assistant", content: [{ type: "tool_use", id: "t1", name: "a.b", input: {} }] }],
      }),
      { model: MODEL },
    );
    const names = r.tools!.map((t) => t.function.name);
    for (const n of names) expect(n).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(names[0]).toMatch(/^mcp__server__x+_[0-9a-f]{8}$/);
    expect(names[1]).toMatch(/^a_b_[0-9a-f]{8}$/);
    const call = r.messages[0];
    expect(call?.role === "assistant" && call.tool_calls?.[0]?.function.name).toBe(names[1]!);
    expect(toolNames.size).toBe(2);

    const back = fromOpenAI(
      {
        choices: [
          { message: { tool_calls: [{ id: "c", function: { name: names[0]!, arguments: "{}" } }] }, finish_reason: "tool_calls" },
        ],
      },
      { model: "claude-opus-5-5", toolNames },
    );
    expect(back.content[0]).toMatchObject({ type: "tool_use", name: longName });
  });

  test("valid names are kept and not put in the map", () => {
    const { toolNames } = toOpenAI(req({ tools: [{ name: "Bash_2-x", input_schema: {} }] }), { model: MODEL });
    expect(toolNames.size).toBe(0);
  });

  test.each<[AnthropicToolChoice, OpenAIToolChoice]>([
    [{ type: "auto" }, "auto"],
    [{ type: "any" }, "required"],
    [{ type: "none" }, "none"],
    [{ type: "tool", name: "Read" }, { type: "function", function: { name: "Read" } }],
  ])("tool_choice %o", (choice, want) => {
    const { req: r } = toOpenAI(req({ tools: [{ name: "Read", input_schema: {} }], tool_choice: choice }), { model: MODEL });
    expect(r.tool_choice).toEqual(want);
    expect(r.parallel_tool_calls).toBeUndefined();
  });

  test("disable_parallel_tool_use sets parallel_tool_calls false; no tools means no tool_choice", () => {
    const withTools = toOpenAI(
      req({ tools: [{ name: "Read", input_schema: {} }], tool_choice: { type: "auto", disable_parallel_tool_use: true } }),
      { model: MODEL },
    ).req;
    expect(withTools.parallel_tool_calls).toBe(false);
    const without = toOpenAI(req({ tool_choice: { type: "any" } }), { model: MODEL }).req;
    expect(without.tools).toBeUndefined();
    expect(without.tool_choice).toBeUndefined();
  });
});

describe("toOpenAI parameters", () => {
  test("maps limits, stops and sampling; drops thinking, metadata and top_k; stream asks for usage", () => {
    const { req: r } = toOpenAI(
      req({ stop_sequences: ["END"], temperature: 0.2, top_p: 0.9, top_k: 5, thinking: { type: "enabled" }, metadata: {}, stream: true }),
      { model: MODEL },
    );
    expect(r).toMatchObject({ max_completion_tokens: 100, stop: ["END"], temperature: 0.2, top_p: 0.9, stream: true });
    expect(r.stream_options).toEqual({ include_usage: true });
    expect(r.max_tokens).toBeUndefined();
    for (const k of ["top_k", "thinking", "metadata"]) expect(k in r).toBe(false);
  });

  test("legacyMaxTokens sends max_tokens instead", () => {
    const { req: r } = toOpenAI(req({}), { model: MODEL, legacyMaxTokens: true });
    expect(r.max_tokens).toBe(100);
    expect(r.max_completion_tokens).toBeUndefined();
    expect(r.stream).toBeUndefined();
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { entryEnv } from "../src/claude/connection.env.ts";
import type { ConnEntry, ConnList } from "../src/claude/connections.types.ts";
import { routeEnv } from "../src/gateway/gateway.env.ts";
import { recentFailure, resetFailures } from "../src/gateway/gateway.failures.ts";
import { entryFp } from "../src/claude/connection.fingerprint.ts";
import { limitKey, limitsPath, readLimits, writeLimits } from "../src/gateway/gateway.limits.ts";
import { gateway, resetGateway } from "../src/gateway/gateway.server.ts";
import { MODELS_TIMEOUT_MS } from "../src/gateway/gateway.upstream.ts";

// The local gateway against a fake OpenAI-type upstream (Bun.serve): security, translation, errors, fallback, abort.

const TOKEN = "sk-openai-real-key-1111"; // test-only
const stops: (() => void)[] = [];
afterEach(() => {
  resetGateway();
  rmSync(limitsPath(), { force: true }); // limits are learned on disk: each test starts unlearned
  for (const s of stops.splice(0)) s();
});

interface Seen { path: string; auth: string; body: Record<string, unknown> }

const MODEL_LIST = () => Response.json({ object: "list", data: [{ id: "gpt-9" }, { id: "gpt-8" }, { id: "gpt-9-mini" }] });

function world(handler: (body: Record<string, unknown>, req: Request) => Response | Promise<Response>, entry: Partial<ConnEntry> = {}, models: () => Response | Promise<Response> = MODEL_LIST) {
  const seen: Seen[] = [];
  let modelCalls = 0;
  const up = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/models")) return (modelCalls++, models());
      const body = (await req.json()) as Record<string, unknown>;
      seen.push({ path, auth: req.headers.get("authorization") ?? "", body });
      return handler(body, req);
    },
  });
  stops.push(() => up.stop(true));
  const list: ConnList = {
    version: 2, mode: "auto", setAt: "x", source: "ui",
    entries: [{ id: "o1", name: "Proxy", kind: "token", api: "openai", baseUrl: `http://127.0.0.1:${up.port}/v1`, token: TOKEN, models: { opus: "big-model", sonnet: "mid-model", haiku: "small-model" }, tokenSetAt: "x", ...entry }],
  };
  const g = gateway({ list: () => list });
  const call = (body: unknown, headers: Record<string, string> = {}, init: RequestInit = {}) =>
    fetch(`${g.url("o1")}/v1/messages?beta=true`, { method: "POST", headers: { authorization: `Bearer ${g.secret}`, "content-type": "application/json", ...headers }, body: JSON.stringify(body), ...init });
  return { g, seen, list, call, modelCalls: () => modelCalls };
}

const chat = (content: string, extra: Record<string, unknown> = {}) => Response.json({ choices: [{ message: { content, ...extra }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 3 } });
const ask = (extra: Record<string, unknown> = {}) => ({ model: "claude-opus-5-5", max_tokens: 100, messages: [{ role: "user", content: "hi" }], ...extra });

describe("security", () => {
  test("bound to 127.0.0.1; HEAD /api/hello answers 200 without the secret", async () => {
    const { g } = world(() => chat("x"));
    expect(g.hostname).toBe("127.0.0.1");
    expect((await fetch(`http://127.0.0.1:${g.port}/api/hello`, { method: "HEAD" })).status).toBe(200);
  });

  test("401 without the secret or with a wrong one; the upstream is never called", async () => {
    const w = world(() => chat("x"));
    const none = await fetch(`${w.g.url("o1")}/v1/messages`, { method: "POST", body: "{}" });
    expect(none.status).toBe(401);
    expect(await none.json()).toMatchObject({ type: "error", error: { type: "authentication_error" } });
    expect((await w.call(ask(), { authorization: "Bearer wrong" })).status).toBe(401);
    expect((await w.call(ask(), { authorization: "", "x-api-key": w.g.secret })).status).toBe(200);
    expect(w.seen.length).toBe(1);
  });

  test("403 with an Origin header or a foreign Host, even with the secret", async () => {
    const w = world(() => chat("x"));
    expect((await w.call(ask(), { origin: "http://evil.example" })).status).toBe(403);
    expect((await w.call(ask(), { host: `evil.example:${w.g.port}` })).status).toBe(403);
    expect((await w.call(ask(), { host: `localhost:${w.g.port}` })).status).toBe(200);
    expect(w.seen.length).toBe(1);
  });

  test("an unknown entry, a GET on messages and an Anthropic-type entry answer 404 not_found_error", async () => {
    const w = world(() => chat("x"));
    const post = (path: string) => fetch(`http://127.0.0.1:${w.g.port}${path}`, { method: "POST", headers: { authorization: `Bearer ${w.g.secret}` }, body: "{}" });
    const get = await fetch(`${w.g.url("o1")}/v1/messages`, { headers: { authorization: `Bearer ${w.g.secret}` } });
    expect(get.status).toBe(404);
    for (const p of ["/c/o1/v1/models", "/c/nope/v1/messages", "/other"]) {
      const r = await post(p);
      expect([p, r.status, ((await r.json()) as { error: { type: string } }).error.type]).toEqual([p, 404, "not_found_error"]);
    }
    w.list.entries[0]!.api = "anthropic";
    delete w.list.entries[0]!.models; // with a map it would be passed through (gateway.passthrough.test.ts)
    expect((await w.call(ask())).status).toBe(404);
    expect(w.seen).toEqual([]);
  });
});

describe("local endpoints", () => {
  const get = (w: ReturnType<typeof world>, path: string) => fetch(`${w.g.url("o1")}${path}`, { headers: { authorization: `Bearer ${w.g.secret}` } });

  test("count_tokens: a chars/4 estimate in Anthropic's shape; the upstream is never called", async () => {
    const w = world(() => chat("x"));
    const body = { model: "claude-opus-5-5", system: "s".repeat(40), messages: [{ role: "user", content: "m".repeat(80) }], tools: [{ name: "t", input_schema: { type: "object" } }] };
    const r = await fetch(`${w.g.url("o1")}/v1/messages/count_tokens`, { method: "POST", headers: { authorization: `Bearer ${w.g.secret}` }, body: JSON.stringify(body) });
    expect(r.status).toBe(200);
    // 40 system + role(4+4) + content(7+80) + tool name(4+1) + input_schema(12) = 152 chars -> 38 tokens
    expect(await r.json()).toEqual({ input_tokens: 38 });
    expect(w.seen).toEqual([]);
  });

  test("count_tokens counts an image as a fixed attachment, not its base64 length", async () => {
    const w = world(() => chat("x"));
    const img = { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(100_000) } };
    const r = await fetch(`${w.g.url("o1")}/v1/messages/count_tokens`, { method: "POST", headers: { authorization: `Bearer ${w.g.secret}` }, body: JSON.stringify({ messages: [{ role: "user", content: [img] }] }) });
    expect(((await r.json()) as { input_tokens: number }).input_tokens).toBeLessThan(2000);
  });

  test("GET /v1/models: tier models first, then the provider's list, all with the claude-via- prefix Claude Code keeps", async () => {
    const w = world(() => chat("x"), { models: { opus: "gpt-9", haiku: "gpt-9-mini" } });
    const r = await get(w, "/v1/models?limit=1000");
    expect(r.status).toBe(200);
    const b = (await r.json()) as { data: { type: string; id: string; display_name: string; description: string }[]; has_more: boolean; first_id: string };
    expect(b.data.map((d) => d.id)).toEqual(["claude-via-gpt-9", "claude-via-gpt-9-mini", "claude-via-gpt-8"]);
    expect(b.data[0]).toMatchObject({ type: "model", display_name: "gpt-9", description: "Heavy model of Proxy" });
    expect(b.data[2]!.description).toBe("Served by Proxy");
    expect(b).toMatchObject({ has_more: false, first_id: "claude-via-gpt-9" });
  });

  test("GET /v1/models: a failing provider list still answers the tier map; an Anthropic-type entry lists its map only", async () => {
    const w = world(() => chat("x"), {}, () => new Response("no", { status: 500 }));
    const ids = async () => ((await (await get(w, "/v1/models")).json()) as { data: { id: string }[] }).data.map((d) => d.id);
    expect(await ids()).toEqual(["claude-via-big-model", "claude-via-mid-model", "claude-via-small-model"]);
    w.list.entries[0]!.api = "anthropic";
    w.list.entries[0]!.models = { sonnet: "glm-4.7" };
    expect(await ids()).toEqual(["claude-via-glm-4.7"]);
  });
});

describe("translation end to end", () => {
  test("non-stream text: real key upstream, the tier model mapped and named in the answer (so cost is priced on it)", async () => {
    const w = world(() => chat("hello there"));
    const r = await w.call(ask());
    expect(r.status).toBe(200);
    const m = (await r.json()) as Record<string, unknown>;
    expect(m).toMatchObject({ type: "message", model: "big-model", content: [{ type: "text", text: "hello there" }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 3 } });
    expect(w.seen[0]).toMatchObject({ path: "/v1/chat/completions", auth: `Bearer ${TOKEN}`, body: { model: "big-model", max_completion_tokens: 100 } });
    await w.call(ask({ model: "claude-haiku-4-5" }));
    expect(w.seen[1]!.body.model).toBe("small-model");
  });

  test("no saved map: the tiers come from the provider's /models list", async () => {
    const w = world(() => chat("x"), { models: undefined });
    await w.call(ask({ model: "claude-sonnet-4-5" }));
    await w.call(ask({ model: "claude-haiku-4-5" }));
    expect(w.seen.map((s) => s.body.model)).toEqual(["gpt-8", "gpt-9-mini"]);
  });

  test("a claude-via- name from /v1/models reaches exactly that provider model", async () => {
    const w = world(() => chat("x"));
    const r = await w.call(ask({ model: "claude-via-gpt-9-mini" }));
    expect(((await r.json()) as { model: string }).model).toBe("gpt-9-mini");
    expect(w.seen[0]!.body.model).toBe("gpt-9-mini");
  });

  test("a failed /models lookup passes the name through and is not repeated on the next request", async () => {
    const w = world(() => chat("x"), { models: undefined }, () => new Response("no", { status: 500 }));
    await w.call(ask({ model: "claude-sonnet-4-5" }));
    const afterFirst = w.modelCalls();
    await w.call(ask({ model: "claude-sonnet-4-5" }));
    expect(afterFirst).toBeGreaterThan(0);
    expect(w.modelCalls()).toBe(afterFirst);
    expect(w.seen.map((s) => s.body.model)).toEqual(["claude-sonnet-4-5", "claude-sonnet-4-5"]);
  });

  test("a hanging /models lookup gives up after MODELS_TIMEOUT_MS and the request still goes through", async () => {
    const w = world(() => chat("x"), { models: undefined }, () => new Promise<Response>(() => undefined));
    const started = Date.now();
    expect((await w.call(ask({ model: "claude-sonnet-4-5" }))).status).toBe(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(MODELS_TIMEOUT_MS - 100);
    expect(w.seen.map((s) => s.body.model)).toEqual(["claude-sonnet-4-5"]);
  }, MODELS_TIMEOUT_MS * 3);

  test("a tool call with a renamed tool comes back under its original name; an image becomes image_url", async () => {
    const long = `mcp__server__${"x".repeat(70)}`;
    const w = world((body) => {
      const name = (body.tools as { function: { name: string } }[])[0]!.function.name;
      return Response.json({ choices: [{ message: { content: null, tool_calls: [{ id: "call_1", function: { name, arguments: '{"a":1}' } }] }, finish_reason: "tool_calls" }] });
    });
    const img = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
    const r = await w.call(ask({ tools: [{ name: long, input_schema: { type: "object" } }], messages: [{ role: "user", content: [{ type: "text", text: "look" }, img] }] }));
    const m = (await r.json()) as { content: unknown[]; stop_reason: string };
    expect(m.content).toEqual([{ type: "tool_use", id: "call_1", name: long, input: { a: 1 } }]);
    expect(m.stop_reason).toBe("tool_use");
    const sent = w.seen[0]!.body as { tools: { function: { name: string } }[]; messages: { content: unknown }[] };
    expect(sent.tools[0]!.function.name).not.toBe(long);
    expect(sent.messages[0]!.content).toEqual([{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }]);
  });

  test("stream text: OpenAI SSE in, Anthropic SSE out", async () => {
    const sse = ['{"choices":[{"delta":{"content":"Hel"}}]}', '{"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}', '{"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}', "[DONE]"]
      .map((d) => `data: ${d}\n\n`).join("");
    const w = world(() => new Response(sse, { headers: { "content-type": "text/event-stream" } }));
    const r = await w.call(ask({ stream: true }));
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    const text = await r.text();
    const events = [...text.matchAll(/^event: (\w+)/gm)].map((m) => m[1]);
    expect(events).toEqual(["message_start", "content_block_start", "content_block_delta", "content_block_delta", "content_block_stop", "message_delta", "message_stop"]);
    expect(text).toContain('"text":"Hel"');
    expect(w.seen[0]!.body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });
});

describe("errors keep the real status and the Anthropic type", () => {
  const rows: [number, Record<string, unknown> | null, number, string][] = [
    [401, null, 401, "authentication_error"],
    [403, null, 403, "permission_error"],
    [402, null, 402, "billing_error"],
    [429, { code: "insufficient_quota" }, 402, "billing_error"],
    [429, null, 429, "rate_limit_error"],
    [404, null, 404, "not_found_error"],
    [400, { code: "bad" }, 400, "invalid_request_error"],
    [422, null, 400, "invalid_request_error"],
    [500, null, 500, "api_error"],
    [502, null, 502, "api_error"],
    [504, null, 504, "api_error"],
    [503, null, 529, "overloaded_error"],
    [529, null, 529, "overloaded_error"],
  ];
  for (const [up, err, status, type] of rows) {
    test(`upstream ${up}${err ? ` ${JSON.stringify(err)}` : ""} -> ${status} ${type}`, async () => {
      const w = world(() => Response.json({ error: { message: "secret upstream text", ...err } }, { status: up, headers: { "retry-after": "17" } }));
      const r = await w.call(ask());
      expect(r.status).toBe(status);
      const body = await r.text();
      expect(JSON.parse(body)).toMatchObject({ type: "error", error: { type } });
      expect(body).not.toContain("secret upstream text");
      expect(r.headers.get("retry-after")).toBe(status === 429 ? "17" : null);
    });
  }

  test("an unreachable upstream -> 502 api_error", async () => {
    const w = world(() => chat("x"), { baseUrl: "http://127.0.0.1:1/v1", models: { opus: "m" } });
    const r = await w.call(ask());
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ error: { type: "api_error" } });
  });
});

describe("upstream call", () => {
  test("a 400 naming max_completion_tokens: one retry with max_tokens, then remembered", async () => {
    const w = world((body) => ("max_completion_tokens" in body ? Response.json({ error: { message: "Unsupported parameter: max_completion_tokens" } }, { status: 400 }) : chat("ok")));
    expect((await w.call(ask())).status).toBe(200);
    expect((await w.call(ask())).status).toBe(200);
    expect(w.seen.map((s) => ["max_completion_tokens" in s.body, s.body.max_tokens])).toEqual([[true, undefined], [false, 100], [false, 100]]);
  });

  test("a 400 rejecting the max_completion_tokens value (too large) is answered as is, without a retry", async () => {
    const w = world(() => Response.json({ error: { message: "max_completion_tokens is too large: 100 > 50" } }, { status: 400 }));
    const r = await w.call(ask());
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ error: { type: "invalid_request_error" } });
    expect(w.seen.length).toBe(1);
  });

  test("the legacy choice is remembered per token: a replaced token tries max_completion_tokens again", async () => {
    const w = world((body) => ("max_completion_tokens" in body ? Response.json({ error: { message: "Unknown parameter: max_completion_tokens" } }, { status: 400 }) : chat("ok")));
    await w.call(ask());
    w.list.entries[0]!.token = "sk-openai-real-key-3333";
    await w.call(ask());
    expect(w.seen.map((s) => "max_completion_tokens" in s.body)).toEqual([true, false, true, false]);
  });

  test("a 400 naming reasoning_effort: one retry without it, then remembered", async () => {
    const w = world((body) => ("reasoning_effort" in body ? Response.json({ error: { message: "Unrecognized request argument supplied: reasoning_effort" } }, { status: 400 }) : chat("ok")));
    const adaptive = { thinking: { type: "adaptive" }, output_config: { effort: "medium" } };
    expect((await w.call(ask(adaptive))).status).toBe(200);
    expect((await w.call(ask(adaptive))).status).toBe(200);
    expect(w.seen.map((s) => s.body.reasoning_effort)).toEqual(["medium", undefined, undefined]);
    expect(w.seen.every((s) => !("output_config" in s.body) && !("thinking" in s.body))).toBe(true);
  });

  describe("a chat with pictures on a provider that takes none", () => {
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "xx" } };
    const history = { messages: [
      { role: "user", content: [image, { type: "text", text: "what is this?" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Read", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [image] }, { type: "text", text: "go on" }] },
    ] };
    const hasImage = (body: Record<string, unknown>) => JSON.stringify(body).includes("image_url");

    test.each([400, 404, 422])("refused with %d naming images: sent once more without them, and the model is told", async (status) => {
      const w = world((body) => (hasImage(body) ? Response.json({ error: { message: "This model does not support image input" } }, { status }) : chat("ok")));
      expect((await w.call(ask(history))).status).toBe(200);
      expect(w.seen.map((s) => hasImage(s.body))).toEqual([true, false]);
      const sent = JSON.stringify(w.seen[1]!.body);
      expect(sent.match(/picture left out: this connection cannot see pictures/g)).toHaveLength(2);
      expect(sent).toContain("what is this?");
    });

    test("another refusal, or no picture in the chat, is not sent again", async () => {
      const other = world(() => Response.json({ error: { message: "bad tool schema" } }, { status: 400 }));
      expect((await other.call(ask(history))).status).toBe(400);
      expect(other.seen).toHaveLength(1);
      resetGateway();
      const none = world(() => Response.json({ error: { message: "This model does not support image input" } }, { status: 400 }));
      expect((await none.call(ask())).status).toBe(400);
      expect(none.seen).toHaveLength(1);
    });
  });

  test("both fallbacks in one call: max_tokens first, then without reasoning_effort", async () => {
    const w = world((body) =>
      "max_completion_tokens" in body ? Response.json({ error: { message: "Unsupported parameter: max_completion_tokens" } }, { status: 400 })
      : "reasoning_effort" in body ? Response.json({ error: { message: "reasoning_effort is not supported by this model" } }, { status: 400 })
      : chat("ok"));
    expect((await w.call(ask({ thinking: { type: "enabled", budget_tokens: 20_000 } }))).status).toBe(200);
    expect(w.seen.map((s) => ["max_completion_tokens" in s.body, s.body.reasoning_effort])).toEqual([[true, "high"], [false, "high"], [false, undefined]]);
  });

  test("a context-length 400 becomes 'prompt is too long' without a retry", async () => {
    const w = world(() => Response.json({ error: { code: "context_length_exceeded", message: "maximum context length is 8192 tokens" } }, { status: 400 }));
    const r = await w.call(ask());
    expect(r.status).toBe(400);
    const body = (await r.json()) as { error: { type: string; message: string } };
    expect(body.error.type).toBe("invalid_request_error");
    expect(body.error.message).toStartWith("prompt is too long");
    expect(w.seen.length).toBe(1);
  });

  test("an upstream redirect is never followed: the key stays with the base URL and the answer is 502", async () => {
    const elsewhere: string[] = [];
    const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (elsewhere.push(req.headers.get("authorization") ?? ""), chat("x")) });
    stops.push(() => other.stop(true));
    const w = world(() => new Response(null, { status: 307, headers: { location: `http://127.0.0.1:${other.port}/v1/chat/completions` } }));
    const r = await w.call(ask());
    expect(r.status).toBe(502);
    expect(elsewhere).toEqual([]);
  });

  test("a 2xx that is not JSON says so", async () => {
    const w = world(() => new Response("<html>login</html>", { status: 200 }));
    const r = await w.call(ask());
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: { message: string } }).error.message).toContain("not JSON");
  });

  test("a replaced token is used on the next request", async () => {
    const w = world(() => chat("x"));
    await w.call(ask());
    w.list.entries[0]!.token = "sk-openai-real-key-2222";
    await w.call(ask());
    expect(w.seen.map((s) => s.auth)).toEqual([`Bearer ${TOKEN}`, "Bearer sk-openai-real-key-2222"]);
  });

  test("the client disconnecting cancels the upstream request", async () => {
    let upstreamAborted = false;
    let reached = false;
    const w = world((_b, req) => {
      reached = true;
      req.signal.addEventListener("abort", () => void (upstreamAborted = true));
      return new Promise<Response>(() => undefined); // never answers
    });
    const ac = new AbortController();
    const pending = w.call(ask(), {}, { signal: ac.signal }).catch(() => null);
    for (let i = 0; i < 100 && !reached; i++) await Bun.sleep(10);
    ac.abort();
    await pending;
    for (let i = 0; i < 100 && !upstreamAborted; i++) await Bun.sleep(10);
    expect(upstreamAborted).toBe(true);
  });
});

describe("routeEnv", () => {
  const base = { PATH: "/bin", ANTHROPIC_API_KEY: "inherited", ANTHROPIC_AUTH_TOKEN: "inherited" };
  test("an Anthropic-type entry gets exactly entryEnv", () => {
    const e: ConnEntry = { id: "a", name: "A", kind: "token", baseUrl: "https://proxy.example", token: TOKEN, tokenSetAt: "x" };
    expect(routeEnv(base, e)).toEqual(entryEnv(base, e));
    expect(routeEnv(base, { ...e, api: "anthropic" })).toEqual(entryEnv(base, e));
  });

  test("an OpenAI-type entry gets the local gateway URL and secret; the real key is absent", () => {
    const e: ConnEntry = { id: "o 1", name: "O", kind: "token", api: "openai", baseUrl: "https://proxy.example/v1", token: TOKEN, tokenSetAt: "x" };
    const env = routeEnv(base, e);
    const g = gateway();
    expect(env.ANTHROPIC_BASE_URL).toBe(`http://127.0.0.1:${g.port}/c/o%201`);
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(g.secret);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(JSON.stringify(env)).not.toContain(TOKEN);
  });
});

describe("learned size limit", () => {
  const big = (n: number) => ask({ messages: [{ role: "user", content: "x".repeat(n) }] });
  const over = (limit: number, prompt = 10) => (body: Record<string, unknown>) =>
    JSON.stringify(body).length > limit
      ? new Response(JSON.stringify({ error: { message: "too large" } }), { status: 413 })
      : Response.json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: prompt, completion_tokens: 1 } });

  test("a 413 is learned: the next big request is refused early as prompt too long, with no upstream hit", async () => {
    resetFailures();
    const w = world(over(30_000));
    const first = await w.call(big(40_000));
    expect(first.status).toBe(400);
    expect(JSON.stringify(await first.json())).toContain("prompt is too long");
    expect(w.seen.length).toBe(1);
    expect(recentFailure("o1", 60_000)).toMatchObject({ kind: "status", status: 413 });
    const again = await w.call(big(40_000));
    expect(again.status).toBe(400);
    expect(JSON.stringify(await again.json())).toContain("prompt is too long");
    expect(w.seen.length).toBe(1);
    expect((await w.call(big(4_000))).status).toBe(200); // smaller still goes through
    expect(w.seen.length).toBe(2);
    expect(routeEnv({}, w.list.entries[0]!).CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("100000");
  });

  test("a success bigger than the fail point raises the limit", async () => {
    const w = world(over(30_000, 50_000)); // the provider reports far more tokens than the estimate
    expect((await w.call(big(40_000))).status).toBe(400);
    expect((await w.call(big(40_000))).status).toBe(400);
    expect(w.seen.length).toBe(1);
    expect((await w.call(big(4_000))).status).toBe(200); // 50000 real tokens >= the fail point: cleared
    expect((await w.call(big(29_000))).status).toBe(200);
    expect(w.seen.length).toBe(3);
  });

  // `est` tokens of prompt: the gateway counts 4 characters as one.
  const sized = (est: number) => big(est * 4);
  const accept = (n: number) => Response.json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: n, completion_tokens: 1 } });
  const quota = () => Response.json({ error: { code: "insufficient_quota", message: "You exceeded your current quota (limit: key/tokens)" } }, { status: 429, headers: { "retry-after": "9" } });
  const sizeOf = (body: Record<string, unknown>) => Math.round(JSON.stringify(body.messages).length / 4);
  const keyOf = (e: ConnEntry) => limitKey(e.id, entryFp(e), "big-model");

  test("a token quota on a small request is a passing rate limit: nothing is learned and bigger requests still go", async () => {
    let limited = false;
    const w = world((body) => (limited ? ((limited = false), quota()) : accept(sizeOf(body))));
    expect((await w.call(sized(82_000))).status).toBe(200);
    limited = true;
    const r = await w.call(sized(27_000));
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("9");
    expect(await r.json()).toMatchObject({ error: { type: "rate_limit_error" } });
    expect((await w.call(sized(40_000))).status).toBe(200);
    expect((await w.call(sized(70_000))).status).toBe(200);
    expect(w.seen.length).toBe(4);
  });

  test("a record stored without a fail time no longer refuses", async () => {
    const w = world(() => accept(40_000));
    const key = keyOf(w.list.entries[0]!);
    writeLimits({ version: 1, limits: { [key]: { okTokens: 82_000, failTokens: 27_000, ratio: 1, at: Date.now() } } });
    expect((await w.call(sized(40_000))).status).toBe(200);
    expect(w.seen.length).toBe(1);
    expect(readLimits().limits[key]!.failTokens).toBeNull();
  });

  test("tiny successes do not inflate the size a token quota is judged by", async () => {
    let next = () => accept(82_000);
    const w = world(() => next());
    expect((await w.call(sized(82_000))).status).toBe(200);
    next = () => accept(30); // about three times the estimate, as small requests with their fixed overhead are
    expect((await w.call(sized(5))).status).toBe(200);
    next = quota;
    expect((await w.call(sized(70_000))).status).toBe(429);
  });

  test("a token-only quota on a huge request asks for compaction but is never learned", async () => {
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (line: string) => void lines.push(line);
    try {
      const w = world(() => quota());
      expect((await w.call(sized(120_000))).status).toBe(400);
      expect((await w.call(sized(120_000))).status).toBe(400);
      expect(w.seen.length).toBe(2);
      expect(routeEnv({}, w.list.entries[0]!).CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined();
    } finally {
      console.warn = warn;
    }
    expect(lines.length).toBe(2);
    expect(lines[0]).toEndWith("known limit none");
  });

  test("a 413 at or below an accepted size is answered as too long but not learned", async () => {
    let next = () => accept(82_000);
    const w = world(() => next());
    expect((await w.call(sized(82_000))).status).toBe(200);
    next = () => new Response("", { status: 413 });
    const r = await w.call(sized(40_000));
    expect(r.status).toBe(400);
    expect(JSON.stringify(await r.json())).toContain("prompt is too long");
    expect(readLimits().limits[keyOf(w.list.entries[0]!)]!.failTokens).toBeNull();
  });

  test("a real oversized refusal is learned, refused early and logged without upstream text", async () => {
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (line: string) => void lines.push(line);
    try {
      const w = world(() => Response.json({ error: { code: "insufficient_quota", message: "Request too large for this key" } }, { status: 429 }));
      expect((await w.call(sized(120_000))).status).toBe(400);
      expect((await w.call(sized(120_000))).status).toBe(400);
      expect(w.seen.length).toBe(1);
    } finally {
      console.warn = warn;
    }
    expect(lines.length).toBe(2);
    expect(lines[0]).toMatch(/^gateway: connection o1 refused a prompt as too large \(429\): ~1200\d\d estimated tokens, known limit 1200\d\d$/);
    expect(lines[1]).toContain("too large (local)");
  });

  test("a network failure is remembered for the turn's cause", async () => {
    resetFailures();
    const w = world(() => chat("x"), { baseUrl: "http://127.0.0.1:9/v1" });
    expect((await w.call(ask())).status).toBe(502);
    expect(recentFailure("o1", 60_000)).toMatchObject({ kind: "network", status: null });
  });
});

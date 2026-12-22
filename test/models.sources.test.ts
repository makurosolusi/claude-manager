import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { ConnEntry } from "../src/claude/connections.types.ts";
import {
  collectSources, fetchAnthropic, fetchOpenAI, fetchOpenRouter, isOAuthToken, openRouterId, readClaudeCode, SOURCE_MAX_BYTES,
} from "../src/models/models.sources.ts";

// A fake provider: Anthropic-type paging, an OpenAI-type list, OpenRouter's public list, a too-big list and an error.
const seen: { path: string; auth: string | null }[] = [];
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    seen.push({ path: url.pathname + url.search, auth: req.headers.get("x-api-key") });
    if (url.pathname === "/v1/models") {
      if (req.headers.get("x-api-key") !== "sk-ant-api-test") return new Response("no", { status: 401 });
      if (url.searchParams.get("after_id") === "claude-opus-5-5") {
        return Response.json({ data: [{ type: "model", id: "claude-sonnet-5-6", display_name: "Claude Sonnet 5.6", created_at: "2026-12-10T00:00:00Z" }], has_more: false });
      }
      return Response.json({
        data: [
          { type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-12-10T00:00:00Z", lifecycle: { status: "active" } },
          { type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-09-01T00:00:00Z", lifecycle: "deprecated" },
        ],
        has_more: true,
        last_id: "claude-opus-5-5",
      });
    }
    if (url.pathname === "/oai/v1/models") return Response.json({ object: "list", data: [{ id: "gpt-5.5" }, { id: "gpt-5.5-mini" }] });
    if (url.pathname === "/openrouter") {
      return Response.json({
        data: [
          { id: "anthropic/claude-opus-5.6", name: "Anthropic: Claude Opus 5.6", created: 1765324800, pricing: { prompt: "0.000004", completion: "0.00002" } },
          { id: "anthropic/claude-opus-5.6:thinking", name: "variant", created: 1765324800, pricing: { prompt: "0.000004", completion: "0.00002" } },
          { id: "openai/gpt-5.5", name: "GPT", created: 1765324800, pricing: { prompt: "0.000001", completion: "0.00001" } },
          { id: "anthropic/claude-haiku-5.6", name: "Anthropic: Claude Haiku 5.6", created: 1765324800, pricing: {} },
        ],
      });
    }
    if (url.pathname === "/big") return new Response(`{"data":[${'"x",'.repeat(SOURCE_MAX_BYTES / 4)}"x"]}`);
    return new Response("boom", { status: 500 });
  },
});
const base = `http://127.0.0.1:${server.port}`;
afterAll(() => server.stop(true));
beforeEach(() => {
  seen.length = 0;
});

const entry = (o: Partial<ConnEntry>): ConnEntry => ({ id: "e1", name: "E", kind: "token", baseUrl: base, token: "sk-ant-api-test", tokenSetAt: "2026-12-01T00:00:00Z", ...o });

describe("Anthropic /v1/models", () => {
  test("reads every page with the key, keeps names, dates and lifecycle", async () => {
    const models = await fetchAnthropic(base, "sk-ant-api-test");
    expect(models!.map((m) => m.id)).toEqual(["claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-6"]);
    expect(models![0]).toEqual({ id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-12-10T00:00:00.000Z", lifecycle: "active" });
    expect(models![1]!.lifecycle).toBe("deprecated");
    expect(seen.map((s) => s.path)).toEqual(["/v1/models?limit=1000", "/v1/models?limit=1000&after_id=claude-opus-5-5"]);
  });

  test("a rejected key is a failed source", async () => {
    expect(await fetchAnthropic(base, "sk-ant-api-wrong")).toBeNull();
  });

  test("a subscription OAuth token is never sent", async () => {
    expect(isOAuthToken("sk-ant-oat01-abc")).toBe(true);
    expect(await fetchAnthropic(base, "sk-ant-oat01-abc")).toBeNull();
    expect(await fetchOpenAI(`${base}/oai`, "sk-ant-oat01-abc")).toBeNull();
    await collectSources([entry({ token: "sk-ant-oat01-abc" }), { id: "l", name: "Login", kind: "login", tokenSetAt: "" }], {
      openRouterUrl: `${base}/openrouter`, claudeCodeCosts: () => null,
    });
    expect(seen.some((s) => s.auth?.startsWith("sk-ant-oat"))).toBe(false);
    expect(seen.map((s) => s.path)).toEqual(["/openrouter"]);
  });
});

describe("other sources", () => {
  test("OpenAI-type list", async () => {
    expect((await fetchOpenAI(`${base}/oai`, "k"))!.map((m) => m.id)).toEqual(["gpt-5.5", "gpt-5.5-mini"]);
    expect(await fetchOpenAI(`${base}/nothing`, "k")).toBeNull();
  });

  test("OpenRouter: Anthropic ids mapped, variants and other vendors dropped, price per MTok", async () => {
    expect(openRouterId("anthropic/claude-opus-5.6")).toBe("claude-opus-5-6");
    expect(openRouterId("anthropic/claude-opus-5.6:thinking")).toBeNull();
    expect(openRouterId("openai/gpt-5.5")).toBeNull();
    const models = (await fetchOpenRouter({ openRouterUrl: `${base}/openrouter` }))!;
    expect(models.map((m) => m.id)).toEqual(["claude-opus-5-6", "claude-haiku-5-6"]);
    expect(models[0]!.display_name).toBe("Claude Opus 5.6");
    expect(models[0]!.created_at).toBe(new Date(1765324800 * 1000).toISOString());
    expect(models[0]!.price!.in).toBeCloseTo(4);
    expect(models[0]!.price!.out).toBeCloseTo(20);
    expect(models[1]!.price).toBeUndefined();
  });

  test("a too-big list and a server error are failed sources", async () => {
    expect(await fetchOpenRouter({ openRouterUrl: `${base}/big` })).toBeNull();
    expect(await fetchOpenRouter({ openRouterUrl: `${base}/error` })).toBeNull();
  });

  test("Claude Code cost cache: ids with rates; absent = failed", () => {
    expect(readClaudeCode({ claudeCodeCosts: () => ({ "claude-opus-5-6": { inputTokens: 4, outputTokens: 20 }, "claude-x": {} }) })).toEqual([
      { id: "claude-opus-5-6", display_name: null, created_at: null, lifecycle: null, price: { in: 4, out: 20 } },
      { id: "claude-x", display_name: null, created_at: null, lifecycle: null },
    ]);
    expect(readClaudeCode({ claudeCodeCosts: () => null })).toBeNull();
  });

  test("collectSources: one result per token entry plus OpenRouter and Claude Code", async () => {
    const results = await collectSources([entry({}), entry({ id: "e2", api: "openai", baseUrl: `${base}/oai`, token: "k" })], {
      openRouterUrl: `${base}/openrouter`, claudeCodeCosts: () => null,
    });
    expect(results.map((r) => [r.name, r.models?.length ?? null])).toEqual([["anthropic", 3], ["openai", 2], ["openrouter", 2], ["claude-code", 0]]);
    expect(results.map((r) => r.label ?? r.name)).toEqual(["E", "E", "openrouter", "claude-code"]);
    expect(results.map((r) => r.key ?? r.name)).toEqual(["conn:e1", "conn:e2", "openrouter", "claude-code"]);
    expect(results[3]!.absent).toBe(true); // no Claude Code cache: nothing to read, not a failure
  });

  test("collectSources: a failing connection says why; another vendor's Anthropic-type list does not count as Anthropic", async () => {
    const results = await collectSources([
      entry({ id: "d", name: "deepseek", baseUrl: `${base}/deepseek/anthropic` }),
      entry({ id: "v", name: "Vendor", baseUrl: `${base}/oai` }),
      entry({ id: "o", name: "OpenRouter", api: "openai", baseUrl: `${base}/nothing` }),
    ], { openRouterUrl: `${base}/openrouter`, claudeCodeCosts: () => null });
    expect(results.slice(0, 3).map((r) => [r.label, r.name, r.models?.length ?? null, r.why ?? null])).toEqual([
      ["deepseek", "anthropic", null, "HTTP 500"],
      ["Vendor", "connection", 2, null],
      ["OpenRouter (connection)", "openai", null, "HTTP 500"],
    ]);
  });
});

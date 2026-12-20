import { test, expect } from "bun:test";
import { tierOf, mapModel, suggestModels, fetchModelIds, fetchAnthropicModelIds } from "../src/gateway/gateway.models";

const OWNER = `gpt-4.1 gpt-4.1-mini gpt-4o gpt-4o-mini gpt-5 gpt-5-mini gpt-5-nano gpt-5.1 gpt-5.2 gpt-5.2-pro gpt-5.4
gpt-5.4-mini gpt-5.4-nano gpt-5.4-pro gpt-5.5 gpt-5.5-pro gpt-5.6-luna gpt-5.6-sol gpt-5.6-terra gpt-6-astra gpt-6-luna
gpt-6-sol gpt-6.1-sol gpt-6.1-terra gpt-6.2-astra gpt-6.2-sol o3 o3-pro text-embedding-3-small`.split(/\s+/);

test("owner's list maps to sol / 5.5 / 5.4-mini", () => {
  expect(OWNER.length).toBe(29);
  expect(suggestModels(OWNER)).toEqual({ opus: "gpt-6.2-sol", sonnet: "gpt-5.5", haiku: "gpt-5.4-mini" });
});

test("order of input does not matter", () => {
  expect(suggestModels([...OWNER].reverse())).toEqual(suggestModels(OWNER));
});

test("only small models", () => {
  expect(suggestModels(["gpt-5-mini", "gpt-5.1-mini", "gpt-4o-mini"])).toEqual({
    opus: "gpt-5.1-mini",
    sonnet: "gpt-5.1-mini",
    haiku: "gpt-5.1-mini",
  });
});

test("no versions and empty list", () => {
  expect(suggestModels(["alpha", "beta-flash"])).toEqual({ opus: "alpha", sonnet: "alpha", haiku: "beta-flash" });
  expect(suggestModels([])).toEqual({});
  expect(suggestModels(["text-embedding-3-small", "whisper-1"])).toEqual({});
});

test("pro is used only when nothing else is left", () => {
  expect(suggestModels(["x-2-pro"]).opus).toBe("x-2-pro");
});

test("tierOf and mapModel", () => {
  expect(tierOf("claude-opus-5-5")).toBe("opus");
  expect(tierOf("claude-haiku-4-5[1m]")).toBe("haiku");
  expect(tierOf("whatever")).toBe("sonnet");
  const map = { opus: "o", haiku: "h" };
  expect(mapModel("claude-opus-5", map)).toBe("o");
  expect(mapModel("claude-sonnet-5", map)).toBe("claude-sonnet-5");
  expect(mapModel("claude-sonnet-5", undefined)).toBe("claude-sonnet-5");
  expect(mapModel("claude-via-gpt-5.5-opus", map)).toBe("gpt-5.5-opus");
  expect(mapModel("claude-via-", map)).toBe("claude-via-");
});

test("dash versions compare as major.minor: claude-opus-4-5 is newer than claude-opus-4-1", () => {
  expect(suggestModels(["claude-opus-4-1", "claude-opus-4-5"]).opus).toBe("claude-opus-4-5");
  expect(suggestModels(["claude-opus-4-5", "claude-opus-4-1"]).opus).toBe("claude-opus-4-5");
  expect(suggestModels(["claude-opus-4-1", "claude-opus-4-10", "claude-opus-4-5"]).opus).toBe("claude-opus-4-10");
  expect(suggestModels(["claude-sonnet-4-5", "claude-opus-4-1"]).opus).toBe("claude-sonnet-4-5"); // 4.5 over 4.1, the tier word does not matter
  expect(suggestModels(["claude-opus-4-1", "claude-opus-5"]).opus).toBe("claude-opus-5"); // 5.0 over 4.1
});

test("model lists: the OpenAI shape needs object list; the Anthropic one takes {data: [{id}]} at {root}/v1/models", async () => {
  const urls: string[] = [];
  const reply = (body: unknown, status = 200) => (async (u: string | URL | Request) => (urls.push(String(u)), Response.json(body, { status }))) as typeof fetch;
  const anthropic = { data: [{ type: "model", id: "glm-5" }, { type: "model", id: 7 }], has_more: false };
  expect(await fetchModelIds("https://p.test/v1", "k", undefined, reply(anthropic))).toBeNull();
  expect(await fetchAnthropicModelIds("https://p.test/api/anthropic/v1/", "k", undefined, reply(anthropic))).toEqual(["glm-5"]);
  expect(await fetchAnthropicModelIds("https://p.test/api/anthropic", "k", undefined, reply({ object: "list", data: [{ id: "kimi-k2" }] }))).toEqual(["kimi-k2"]);
  expect(urls.slice(1)).toEqual(["https://p.test/api/anthropic/v1/models", "https://p.test/api/anthropic/v1/models"]);
  expect(await fetchAnthropicModelIds("https://p.test", "k", undefined, reply({ error: "no" }, 404))).toBeNull();
  expect(await fetchAnthropicModelIds("https://p.test", "k", undefined, reply({ data: "x" }))).toBeNull();
});

import { test, expect } from "bun:test";
import { tierOf, mapModel, suggestModels } from "../src/gateway/gateway.models";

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
});

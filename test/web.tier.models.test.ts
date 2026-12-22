import { describe, expect, test } from "bun:test";
import { normalizeModelId as serverNormalize } from "../src/tiers/tiers.catalog.ts";
import { catalogLine, LATEST_MODEL as LATEST,refreshFailureText, resolveModel, fmtPrice, newerSuggestion, selectionChanged, normalizeModelId, groupByFamily, isAliasValue, modelVersion, newerInFamily, validateModelId } from "../src/web/lib/tier.models.ts";

const ids = (...a: string[]) => a.map((id) => ({ id }));

describe("tier.models", () => {
  test("modelVersion parses family, major, minor", () => {
    expect(modelVersion("claude-sonnet-5-5")).toEqual({ family: "sonnet", major: 5, minor: 5 });
    expect(modelVersion("claude-opus-5")).toEqual({ family: "opus", major: 5, minor: 0 });
    expect(modelVersion("gpt-4")).toBeNull();
  });
  test("dated and [1m] ids are normalized", () => {
    expect(modelVersion("claude-haiku-4-5-20251001")).toEqual({ family: "haiku", major: 4, minor: 5 });
    expect(modelVersion("claude-sonnet-4-5[1m]")?.minor).toBe(5);
  });
  test("newerInFamily: 5-6 beats 5-5, highest wins", () => {
    expect(newerInFamily("claude-sonnet-5-5", ids("claude-sonnet-5-6", "claude-sonnet-5-7", "claude-sonnet-5-5"))).toBe("claude-sonnet-5-7");
    expect(newerInFamily("claude-sonnet-5-5", ids("claude-sonnet-5-5"))).toBeNull();
  });
  test("nothing is newer across families", () => {
    expect(newerInFamily("claude-sonnet-5-5", ids("claude-opus-9-9", "claude-haiku-9-9"))).toBeNull();
  });
  test("alias rejection and pin validation", () => {
    expect(isAliasValue("opusplan")).toBe(true);
    expect(validateModelId("sonnet")).toBe('model must be a full model ID, not the alias "sonnet"');
    expect(validateModelId("bad id!")).toBe('invalid model id "bad id!"');
    expect(validateModelId("x".repeat(129))).toContain("invalid model id");
    expect(validateModelId("claude-sonnet-5-6")).toBeNull();
  });
  test("groupByFamily orders families and sorts versions descending", () => {
    const g = groupByFamily(ids("zzz", "claude-haiku-5-5", "claude-sonnet-4-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-1"));
    expect(g.map((x) => x.family)).toEqual(["opus", "sonnet", "haiku", "fable", "other"]);
    expect(g[1]!.items.map((i) => i.id)).toEqual(["claude-sonnet-5-5", "claude-sonnet-4-5"]);
  });
  test("fmtPrice", () => {
    expect(fmtPrice(4, 20)).toBe("$4 in · $20 out / MTok");
    expect(fmtPrice(null, 20)).toBe("Price not known yet");
  });
  test("latest is a valid tier value and resolves to the newest known id", () => {
    expect(validateModelId(LATEST)).toBeNull();
    expect(validateModelId(" latest ")).toBeNull();
    expect(resolveModel(LATEST, "claude-opus-5-6", "claude-opus-5-5")).toBe("claude-opus-5-6");
    expect(resolveModel(LATEST, null, "claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(resolveModel("claude-opus-5-4", "claude-opus-5-6", "claude-opus-5-5")).toBe("claude-opus-5-4");
  });
  test("groupByFamily lists the newest release first, then by version", () => {
    const g = groupByFamily([
      { id: "claude-opus-5-5", created_at: "2026-06-01T00:00:00Z" },
      { id: "claude-opus-5-6", created_at: "2026-12-01T00:00:00Z" },
      { id: "claude-opus-4-9", created_at: null },
      { id: "claude-opus-5-7" },
    ]);
    expect(g[0]!.items.map((i) => i.id)).toEqual(["claude-opus-5-6", "claude-opus-5-5", "claude-opus-5-7", "claude-opus-4-9"]);
  });
  test("catalogLine says when and where the list came from, or what failed", () => {
    const ago = () => "2h ago";
    expect(catalogLine(undefined, 0, ago)).toBe("Model list not checked yet.");
    expect(catalogLine({ state: "live", checked_at: "2026-12-22T00:00:00Z", sources: [{ name: "anthropic", ok: true }, { name: "openrouter", ok: false }] }, 0, ago))
      .toBe("Checked 2h ago · Anthropic ✓ OpenRouter ✗");
    expect(catalogLine({ state: "fallback", checked_at: null, sources: [{ name: "anthropic", ok: false }, { name: "openrouter", ok: false }] }, 0, ago))
      .toBe("Showing the built-in list; couldn't reach Anthropic, OpenRouter.");
  });
  test("a 404 from Check now means the route is not there yet", () => {
    expect(refreshFailureText(404, "not found")).toBe("Checking is not available yet.");
    expect(refreshFailureText(500, "boom")).toBe("Couldn't check for new models. boom");
  });
  test("normalizeModelId agrees with the server on sample ids", () => {
    for (const id of ["claude-sonnet-5-5", "Claude-Opus-5-5[1m]", "claude-haiku-4-5-20251001", " claude-sonnet-4-5-20250929[1m] ", "fable", "gpt-4"]) {
      expect(normalizeModelId(id)).toBe(serverNormalize(id));
    }
    expect(normalizeModelId("Claude-Haiku-4-5-20251001[1m]")).toBe("claude-haiku-4-5");
  });
});

describe("[1m] and date suffixes", () => {
  test("selectionChanged compares the raw trimmed ids", () => {
    expect(selectionChanged("claude-opus-4-6", "claude-opus-4-6[1m]")).toBe(true);
    expect(selectionChanged("claude-opus-4-6[1m]", "claude-opus-4-6")).toBe(true);
    expect(selectionChanged("claude-opus-4-6-20260101", "claude-opus-4-6")).toBe(true);
    expect(selectionChanged(" claude-opus-4-6 ", "claude-opus-4-6")).toBe(false);
    expect(selectionChanged("opus", "claude-opus-4-6")).toBe(false);
    expect(selectionChanged("", "claude-opus-4-6")).toBe(false);
  });
  test("newerSuggestion carries [1m] over", () => {
    const m = ids("claude-opus-4-6", "claude-opus-4-7");
    expect(newerSuggestion("claude-opus-4-6[1m]", m)).toBe("claude-opus-4-7[1m]");
    expect(newerSuggestion("claude-opus-4-6", m)).toBe("claude-opus-4-7");
    expect(newerSuggestion("claude-opus-4-7[1m]", m)).toBeNull();
    expect(newerSuggestion("claude-opus-4-7", ids("claude-opus-4-8[1m]"))).toBe("claude-opus-4-8[1m]");
  });
});

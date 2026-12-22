import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TierModelOption, TierSummary } from "../src/server/tiers.types.ts";
import { ModelPicker } from "../src/web/components/model.picker.tsx";
import { TierCard } from "../src/web/components/tier.card.tsx";
import { TierModelsLink } from "../src/web/pages/agents.page.tsx";

const opt = (id: string, more: Partial<TierModelOption> = {}): TierModelOption => ({
  id, input_usd: 5, output_usd: 25, in_pricing: true, requests_30d: 0, display_name: null, created_at: null, is_new: false, lifecycle: "active", sources: [], ...more,
});
const summary = (more: Record<string, unknown> = {}) => ({
  tier: "think", alias: "opus", env: "ANTHROPIC_DEFAULT_OPUS_MODEL", model: "claude-opus-5-5", requests_30d: 0, cost_30d: 0, unpriced_30d: 0, estimate_30d: {}, ...more,
}) as TierSummary;

describe("model picker", () => {
  test("offers Always the newest first, lists the newest release first and marks new models", () => {
    const html = renderToStaticMarkup(createElement(ModelPicker, {
      models: [opt("claude-opus-5-5", { created_at: "2026-06-01T00:00:00Z" }), opt("claude-opus-5-6", { created_at: "2026-12-01T00:00:00Z", is_new: true }), opt("claude-opus-5-7", { input_usd: null })],
      current: "claude-opus-5-5", value: "latest", estimate: {}, onChange: () => {}, family: "opus", latest: "claude-opus-5-6",
    }));
    expect(html.indexOf("Always the newest Opus")).toBeGreaterThan(-1);
    expect(html).toContain("(now claude-opus-5-6)");
    expect(html.indexOf("Always the newest Opus")).toBeLessThan(html.indexOf("claude-opus-5-5</span>"));
    expect(html.indexOf("claude-opus-5-6</span>")).toBeLessThan(html.indexOf("claude-opus-5-5</span>"));
    expect(html.match(/>New</g)?.length).toBe(1);
    expect(html).toContain("Price not known yet");
    expect(html).toMatch(/checked=""[^>]*\/><span class="text-sm font-medium">Always the newest Opus/);
  });
});

describe("tier card", () => {
  const card = (s: TierSummary, newer: string | null) => renderToStaticMarkup(createElement(TierCard, { tier: "think", summary: s, agents: [], newer, write: true, onEdit: () => {} }));
  test("an auto tier shows Auto · newest and no newer-model button", () => {
    const html = card(summary({ follows_latest: true, latest: "claude-opus-5-6" }), "claude-opus-5-6");
    expect(html).toContain("Auto · newest");
    expect(html).not.toContain("Use claude-opus-5-6");
  });
  test("a pinned tier offers Use <newer>", () => {
    const html = card(summary({ follows_latest: false }), "claude-opus-5-6");
    expect(html).not.toContain("Auto · newest");
    expect(html).toContain("Use claude-opus-5-6");
  });
});

describe("team page link", () => {
  test("one line names each tier's model and links to Settings › Models", () => {
    const html = renderToStaticMarkup(createElement(TierModelsLink, { tiers: { tiers: [summary(), summary({ tier: "work", model: "claude-sonnet-5-5" })], models: [], etag: "e", days: 30, catalog: { state: "fallback", checked_at: null, sources: [] } } }));
    expect(html).toContain("Tier models: Think claude-opus-5-5 · Work claude-sonnet-5-5 · Basic …");
    expect(html).toContain('href="#/settings/models"');
  });
});

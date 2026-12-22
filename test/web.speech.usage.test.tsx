import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { speechLine, SpeechUsagePanel } from "../src/web/components/speech.usage.tsx";
import { MicButton } from "../src/web/components/mic.button.tsx";
import type { SpeechUsage } from "../src/speech/speech.types.ts";

// test-only fixture
const row = (o: Partial<SpeechUsage["providers"][number]> = {}): SpeechUsage["providers"][number] => ({
  id: "openai", name: "OpenAI", listen: { n: 0, seconds: 0 }, speak: { n: 0, chars: 0 }, usd: 0, unpriced: 0, fallbacks: 0, ...o,
});

test("the Speech panel is hidden when nothing was used", () => {
  expect(renderToStaticMarkup(createElement(SpeechUsagePanel, { data: undefined }))).toBe("");
  expect(renderToStaticMarkup(createElement(SpeechUsagePanel, { data: { providers: [], totalUsd: 0 } }))).toBe("");
});

test("the Speech panel lists each provider with what it heard, said and cost", () => {
  const data: SpeechUsage = {
    providers: [row({ listen: { n: 3, seconds: 95 }, usd: 0.02 }), row({ id: "openrouter", name: "OpenRouter", listen: { n: 1, seconds: 4 }, speak: { n: 2, chars: 1200 }, usd: 0.5, fallbacks: 1 })],
    totalUsd: 0.52,
  };
  const html = renderToStaticMarkup(createElement(SpeechUsagePanel, { data }));
  expect(html).toContain(">Speech<");
  expect(html).toContain("$0.52 total");
  expect(html).toContain("heard 3 clips (1:35)");
  expect(html).toContain("spoke 2 updates (1,200 characters)");
  expect(html).toContain("took over 1 time");
  expect(speechLine(row())).toBe("no successful calls");
});

test("the mic starts as a Talk toggle, row height on desktop and 44 px on touch", () => {
  const html = renderToStaticMarkup(createElement(MicButton, { onText: () => undefined }));
  expect(html).toContain('aria-label="Talk"');
  expect(html).toContain('aria-pressed="false"');
  expect(html).toContain("h-8");
  expect(html).toContain("max-sm:h-11");
});

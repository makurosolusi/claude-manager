import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { StatStrip } from "../src/web/components/kpi.card.tsx";

// The phone row scrolls inside its own box. An absolute sr-only child escapes that box unless strip and tile are positioned.
test("a swiping stat strip and its tiles are the positioned boxes of their screen-reader text", () => {
  const html = renderToStaticMarkup(<StatStrip label="Period" items={[{ label: "Sessions", value: "131", delta: { value: 3, unit: "pct", periodLabel: "30d" } }]} />);
  expect(html).toContain('class="sr-only"');
  expect(html).toMatch(/^<section aria-label="Period" class="relative [^"]*max-sm:overflow-x-auto[^>]*><div class="relative /);
});

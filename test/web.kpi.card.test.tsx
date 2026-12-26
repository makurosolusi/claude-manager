import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { KpiCard } from "../src/web/components/kpi.card.tsx";

// The phone KPI row scrolls inside its own box. An absolute sr-only child escapes that box unless the card is positioned.
test("a KPI card is the positioned box of its screen-reader text", () => {
  const html = renderToStaticMarkup(<KpiCard label="Sessions" value="131" delta={{ value: 3, unit: "pct", periodLabel: "30d" }} />);
  expect(html).toContain('class="sr-only"');
  expect(html).toMatch(/^<section class="relative /);
});

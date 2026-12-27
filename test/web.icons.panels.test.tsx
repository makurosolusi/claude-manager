import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Coins, History } from "lucide-react";
import { Panel as BudgetPanel } from "../src/web/components/budget.panel.tsx";
import { Panel } from "../src/web/components/panel.tsx";
import { PanelSection } from "../src/web/components/panel.section.tsx";

const html = renderToStaticMarkup;

test("a panel title gets its icon before the words and the count, hidden from the accessible name", () => {
  const out = html(<Panel icon={Coins} title="Cost per day" count={3}>x</Panel>);
  expect(out).toMatch(/<h2[^>]*><svg[^>]*lucide-coins[^>]*size-3\.5 shrink-0[^>]*aria-hidden="true"[^>]*>.*<\/svg><span class="min-w-0">Cost per day<\/span><span[^>]*>3<\/span><\/h2>/);
});

test("a panel without an icon keeps its plain heading", () => {
  expect(html(<Panel title="Cost per day">x</Panel>)).toContain('<h2 class="text-[13px] font-medium text-muted-foreground">Cost per day</h2>');
  expect(html(<BudgetPanel title="Limits">x</BudgetPanel>)).toMatch(/<h2 id="[^"]+" class="text-sm font-semibold">Limits<\/h2>/);
});

test("a collapsible section reads arrow, icon, title", () => {
  const out = html(<PanelSection collapsible icon={History} title="Earlier">x</PanelSection>);
  expect(out).toMatch(/lucide-chevron-right.*lucide-history.*>Earlier</);
});

test("the budget panel draws its icon inside the heading", () => {
  expect(html(<BudgetPanel icon={Coins} title="Limits">x</BudgetPanel>)).toMatch(/<h2[^>]*><svg[^>]*lucide-coins[^>]*size-4 shrink-0/);
});

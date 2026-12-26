import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PillNav } from "../src/web/components/ui/tabs.tsx";
import { mergeItems } from "../src/web/lib/palette.sources.ts";

// QC batch 9 (main 1232224d), T-592 navigation, run in a real browser on an isolated dashboard. Each test pins one measured failure and
// fails on purpose until the product is fixed.

const pages = (q: string) => mergeItems(q, [], []).filter((i) => i.group === "Pages");

// FAIL palette, type "nodes" (the old Nodes page, now Devices > Remotes, still at #/nodes): the palette returns only "What's new".
// "remotes" finds Remotes and Devices; the old names Logs, Home and Analytics are in OLD_NAMES (palette.sources.ts), Nodes is not.
test("the old name 'nodes' finds Remotes under Devices", () => {
  expect(pages("nodes").map((p) => p.href)).toContain("#/remotes");
});

// FAIL Team > Hire (#/market) at 280 px: the page's own "Market sections" nav (Browse, Divisions, Installed) is `flex border-b` with no
// overflow-x-auto, so "Installed" ends at x=315 in a 280 px window and the page scrolls sideways (scrollWidth 315 / 280). Every other
// strip in the new navigation scrolls inside its own box.
test("the Market sections nav scrolls inside its box on a narrow screen", async () => {
  const src = await Bun.file(new URL("../src/web/pages/market.page.tsx", import.meta.url)).text();
  // The label comes from market.words.ts since 705affe2 (English "Market sections"); the row is the shared PillNav.
  expect(src).toMatch(/<PillNav label=\{SAY\(\)\.sections\}/);
  const html = renderToStaticMarkup(createElement(PillNav, { label: "Market sections", current: "browse", children: createElement("a", { href: "#/market" }, "Installed") }));
  expect(html).toMatch(/^<nav aria-label="Market sections" class="[^"]*\bmin-w-0\b[^"]*\bmax-w-full\b[^"]*"><div[^>]*class="[^"]*\boverflow-x-auto\b[^"]*"><a href="#\/market">Installed/);
});

// The top bar's chips (Search, range, status) ended at x=303 in a 280 px window on /logs and /analytics: the chip group was `shrink-0`.
// It now shrinks and scrolls inside the bar.
test("the top-bar chip group scrolls inside the bar on a narrow screen", async () => {
  const src = await Bun.file(new URL("../src/web/components/shell.topbar.tsx", import.meta.url)).text();
  const group = src.match(/<div className="(ml-auto[^"]*)">/);
  expect(group?.[1]).toMatch(/overflow-x-auto/);
  expect(group?.[1]).toMatch(/min-w-0/);
  expect(group?.[1]).not.toMatch(/shrink-0/);
});

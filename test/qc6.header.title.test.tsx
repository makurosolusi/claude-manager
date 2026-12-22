import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Tooltip } from "../src/web/components/ui/tooltip.tsx";

// QC batch 6 (main 72f7f02c): at 390 px a chat's header has 7 icon buttons (7 x 44 px), so the left zone shrinks to ~0. The title's
// rename button (Tooltip wrapper has max-w-full min-w-0) was measured 12x44 at x=60..72 while "Show activity" sits at x=59..103:
// the clipped title overlaps the activity icon ("C" drawn under the icon). At 280 px the header also scrolls (343 > 280).
// The frame's own comment promises "two zones that never overlap", so the left zone must clip what does not fit.
// Layout cannot be measured in bun test; this pins the markup that keeps the title inside its zone (it fails until the zone clips).
test("the header's title zone clips its content so a squeezed title cannot paint over the right-hand icons", async () => {
  const src = await Bun.file("src/web/components/workspace.frame.tsx").text();
  const zone = /<div className="(flex min-w-0 items-center gap-1 px-1[^"]*)">\s*\{project &&/.exec(src)?.[1] ?? "";
  expect(zone).not.toBe("");
  expect(zone).toContain("overflow-hidden");
});

test("the header keeps room for the title and lets its icon zone scroll inside itself instead of the page (280 px)", async () => {
  const src = await Bun.file("src/web/components/workspace.frame.tsx").text();
  expect(src).toContain("grid-cols-[minmax(6rem,1fr)_minmax(0,auto)]");
  expect(src).toMatch(/<ScrollFade\b[^>]*>\s*\{\/\* Groups/);
});

test("below sm, Minimize and Files leave the header row for labelled items in the ⋯ menu", async () => {
  const src = await Bun.file("src/web/components/workspace.frame.tsx").text();
  expect(src).toMatch(/<div className=\{cn\("contents", chatMenu && "max-sm:hidden"\)\}>\s*\{minimize && <IconButton label="Minimize chat"[\s\S]*?id=\{PANEL_TOGGLE_ID\}[\s\S]*?<\/div>/);
  expect(src).toContain("const PHONE_ITEM = `${MENU_ITEM} sm:hidden`;");
  const slot = /<HeaderSlot target=\{HEADER_MENU_SLOT_ID\}>([\s\S]*?)<\/HeaderSlot>/.exec(src)?.[1] ?? "";
  expect(slot).toContain("Minimize chat");
  expect(slot).toContain('{panel.open ? "Hide files" : "Show files"}');
  expect(slot.match(/className=\{PHONE_ITEM\}/g)?.length).toBe(2);
  // Only a chat's ⋯ menu takes them; a full-page view keeps the icons in the row and has no ⋯ menu (web.layers test).
  expect(src).toContain("const chatMenu = !!(details || onRename || onDelete);");
  expect(src).toContain("{chatMenu && (minimize || panel) && (");
});

test("a tooltip wrapper keeps its content's size unless the call site opts in to shrinking", () => {
  const html = renderToStaticMarkup(<Tooltip content="x"><button>t</button></Tooltip>);
  const wrapper = /class="([^"]*group\/tip[^"]*)"/.exec(html)?.[1] ?? "";
  expect(wrapper).not.toContain("min-w-0");
});

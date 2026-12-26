import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PageHeader } from "../src/web/components/page.header.tsx";
import { fadeEdges, fadeMask, ScrollFade } from "../src/web/components/ui/scroll.fade.tsx";
import { pillClass, PillNav, Tabs, tabStep } from "../src/web/components/ui/tabs.tsx";

// No DOM library in the repo: key handling is driven with small fakes, markup is checked with renderToStaticMarkup.
const g = globalThis as Record<string, unknown>;
const savedDocument = g.document;
afterEach(() => { if (savedDocument === undefined) delete g.document; else g.document = savedDocument; });

const items = [{ id: "a", label: "Alpha", count: 3 }, { id: "b", label: "Beta", marker: <i data-dot /> }, { id: "c", label: "Gamma" }] as const;
const html = (el: React.ReactElement) => renderToStaticMarkup(el);

function press(value: string, key: string) {
  const changed: string[] = [];
  const focused: string[] = [];
  g.document = { getElementById: (id: string) => ({ focus: () => focused.push(id) }) };
  let prevented = false;
  const row = Tabs({ items, value, onChange: (id) => changed.push(id), label: "Views", idBase: "v" })!;
  (row.props as { onKeyDown: (e: unknown) => void }).onKeyDown({ key, preventDefault: () => { prevented = true; } });
  return { changed, focused, prevented };
}

describe("Tabs keys", () => {
  test("arrows wrap, Home and End jump; the new tab is selected and focused", () => {
    expect(press("a", "ArrowRight")).toEqual({ changed: ["b"], focused: ["v-tab-b"], prevented: true });
    expect(press("c", "ArrowRight").changed).toEqual(["a"]);
    expect(press("a", "ArrowLeft").changed).toEqual(["c"]);
    expect(press("b", "Home").changed).toEqual(["a"]);
    expect(press("a", "End")).toMatchObject({ changed: ["c"], focused: ["v-tab-c"] });
  });
  test("other keys are left alone", () => {
    expect(press("a", "Enter")).toEqual({ changed: [], focused: [], prevented: false });
    expect(tabStep("ArrowRight", 0, 0)).toBe(-1);
  });
});

describe("Tabs markup", () => {
  const out = html(<Tabs items={items} value="b" onChange={() => {}} label="Views" idBase="v" end={<span>12 total</span>} />);
  test("tablist is named; each tab links to its panel; only the active one is in the tab order", () => {
    expect(out).toContain('role="tablist"');
    expect(out).toContain('aria-label="Views"');
    expect(out).toMatch(/id="v-tab-a"[^>]*role="tab"[^>]*aria-selected="false"[^>]*aria-controls="v-panel-a"[^>]*tabindex="-1"/);
    expect(out).toMatch(/id="v-tab-b"[^>]*role="tab"[^>]*aria-selected="true"[^>]*aria-controls="v-panel-b"[^>]*tabindex="0"/);
  });
  test("count, marker and end content render; tabs are hit-sized with an inset focus ring", () => {
    expect(out).toContain('<span class="ml-1.5 tabular-nums text-fg-subtle">3</span>');
    expect(out).toContain("<i data-dot");
    expect(out).toContain("12 total");
    expect(out).toContain("h-touch");
    expect(out).toContain("sm:h-hit");
    expect(out).toContain("focus-ring-inset");
  });
  test("segment variant sits on a muted track; line variant has an underline", () => {
    expect(html(<Tabs items={items} value="a" onChange={() => {}} label="L" idBase="s" variant="segment" />)).toContain("bg-muted");
    expect(out).toContain("border-b");
  });
  test("no items renders nothing", () => {
    expect(Tabs({ items: [], value: "a", onChange: () => {}, label: "None", idBase: "n" })).toBeNull();
  });
});

describe("PillNav", () => {
  test("a nav of links on the segment track, the current one filled like a picked tab", () => {
    const out = html(<PillNav label="Views" current="b"><a href="#/a" className={pillClass(false)}>A</a><a href="#/b" aria-current="page" className={pillClass(true)}>B</a></PillNav>);
    expect(out).toMatch(/<nav aria-label="Views" class="[^"]*bg-muted/);
    expect(out).not.toContain("tablist");
    expect(out).toMatch(/aria-current="page" class="[^"]*bg-tone-info-bg/);
    expect(out).not.toContain("border-b");
  });
});

describe("PageHeader tabs slot", () => {
  test("PageHeader puts the tabs under the title; sticky is opt-in", () => {
    const tabs = <Tabs items={items} value="a" onChange={() => {}} label="Views" idBase="p" />;
    const plain = html(<PageHeader title="Home" tabs={tabs} />);
    expect(plain.indexOf("<h1")).toBeLessThan(plain.indexOf('role="tablist"'));
    expect(plain).not.toContain("sticky");
    expect(html(<PageHeader title="Home" sticky />)).toContain("sticky top-0");
  });
});

describe("ScrollFade overflow", () => {
  test("an edge fades only when there is more to scroll that way", () => {
    expect(fadeEdges({ pos: 0, size: 300, view: 300 })).toEqual({ start: false, end: false });
    expect(fadeEdges({ pos: 0, size: 600, view: 300 })).toEqual({ start: false, end: true });
    expect(fadeEdges({ pos: 150, size: 600, view: 300 })).toEqual({ start: true, end: true });
    expect(fadeEdges({ pos: 300, size: 600, view: 300 })).toEqual({ start: true, end: false });
    expect(fadeEdges({ pos: 299.5, size: 600, view: 300 })).toEqual({ start: true, end: false });
  });
  test("a row that fits has no mask; an overflowing one masks the right edge only at the start", () => {
    expect(fadeMask("x", { start: false, end: false })).toBeUndefined();
    const end = fadeMask("x", { start: false, end: true })!;
    expect(end.maskImage).toContain("to right");
    expect(end.maskImage).toContain("#000 0,");
    expect(end.maskImage).toContain("transparent 100%");
    expect(fadeMask("y", { start: true, end: false })!.maskImage).toContain("to bottom");
  });
  test("the box scrolls along its axis and hides the scrollbar", () => {
    expect(html(<ScrollFade>x</ScrollFade>)).toContain("overflow-x-auto");
    expect(html(<ScrollFade axis="y">x</ScrollFade>)).toContain("overflow-y-auto");
    expect(html(<ScrollFade>x</ScrollFade>)).toContain("scrollbar-width:none");
  });
});

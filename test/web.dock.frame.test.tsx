import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cardCount, DockCard, WIDGET_BODY, WIDGET_HEAD } from "../src/web/components/workspace.dock.cards.tsx";
import { NeedsListedTile } from "../src/web/components/workspace.dock.needs.tile.tsx";
import { DockTile }from "../src/web/components/workspace.dock.tile.tsx";

// The widget frame is told apart by tone only (T-1830). test-only fixtures
const read = (file: string) => readFileSync(new URL(`../src/web/${file}`, import.meta.url), "utf8");
const index = read("index.css");
const sleep = read("sleep.theme.css");

/** The tokens of the block that starts at `selector`. */
function tokens(css: string, selector: string): Record<string, string> {
  const from = css.indexOf(selector);
  expect(from).toBeGreaterThanOrEqual(0);
  const block = css.slice(css.indexOf("{", from + selector.length - 1) + 1, css.indexOf("}", from));
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(oklch\([^)/]*\)|#[0-9a-f]{6})/g)].map((m) => [m[1]!, m[2]!]));
}

/** WCAG relative luminance of a solid `oklch()` or hex colour. */
function luminance(color: string): number {
  let rgb: number[];
  if (color.startsWith("#")) {
    rgb = [1, 3, 5].map((i) => { const v = parseInt(color.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  } else {
    const [L, C, H] = color.slice(6, -1).split(/\s+/).map(Number) as [number, number, number];
    const a = C * Math.cos((H * Math.PI) / 180), b = C * Math.sin((H * Math.PI) / 180);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
      .map((v) => Math.min(1, Math.max(0, v)));
  }
  return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;
}
const ratio = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };

const light = tokens(index, ":root {");
const dark = { ...light, ...tokens(index, ':root[data-theme="dark"] {') };
const THEMES = {
  light, dark,
  "sleep light": { ...light, ...tokens(sleep, "html:root[data-sleep] {") },
  "sleep dark": { ...dark, ...tokens(sleep, 'html:root[data-sleep][data-theme="dark"] {') },
};
const SURFACES = ["widget", "widget-head", "widget-hover", "widget-inset", "widget-inset-hover"];

describe("the widget tones", () => {
  test("the two dark blocks of each file agree", () => {
    const widget = (t: Record<string, string>) => SURFACES.map((n) => t[n]);
    expect(widget(tokens(index, ':root:not([data-theme="light"]) {'))).toEqual(widget(dark));
    expect(widget(tokens(sleep, 'html:root[data-sleep]:not([data-theme="light"]) {'))).toEqual(widget(THEMES["sleep dark"]));
  });
  for (const [name, t] of Object.entries(THEMES)) {
    test(`${name}: header stands off the body, and text, warnings and focus read on every tone`, () => {
      expect(ratio(t.widget!, t["widget-head"]!)).toBeGreaterThanOrEqual(1.12);
      if (name.endsWith("dark")) expect(ratio(t.background!, t.widget!)).toBeGreaterThanOrEqual(1.12);
      else expect(ratio(t.background!, t["widget-head"]!)).toBeGreaterThanOrEqual(1.05);
      for (const surface of SURFACES) {
        for (const text of ["foreground", "muted-foreground", "tone-warning-fg"]) expect(ratio(t[text]!, t[surface]!)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(t.ring ?? t.brand!, t[surface]!)).toBeGreaterThanOrEqual(3);
      }
    });
  }
});

const card = (collapsed: boolean) => renderToStaticMarkup(createElement(DockCard, { id: "files", title: "Files", count: cardCount(2, "file", "files"), collapsed, onToggle: () => {}, children: "body" }));
const tile = (open: boolean) => renderToStaticMarkup(createElement(DockTile, { id: "files", title: "Files", fact: "newest.png", count: cardCount(2, "file", "files"), open, wide: open, onToggle: () => {}, children: "body" }));
const summary = (html: string) => /<summary[^>]*>.*<\/summary>/.exec(html)![0];
const inner = (html: string) => summary(html).replace(/^<summary[^>]*>/, "");

describe("one frame for the big and the small card", () => {
  test("an open small card has the big card's header, without its fact", () => {
    expect(inner(tile(true))).toBe(inner(card(false)));
    for (const html of [tile(true), card(false)]) {
      for (const name of WIDGET_HEAD.split(" ")) expect(summary(html).replaceAll("&amp;", "&")).toContain(name);
      expect(html).toContain(`class="${WIDGET_BODY}"`);
    }
    expect(tile(true)).not.toContain("newest.png");
  });
  test("an opened small card shows its count", () => {
    expect(summary(tile(true))).toContain(">, 2 files</span>");
  });
  test("the listed Needs you tile is band too, with its hover tone as a class of its own", () => {
    const html = renderToStaticMarkup(createElement(NeedsListedTile, { title: "Needs you", count: 2, wide: false }));
    const classes = /<button[^>]*class="([^"]*)"/.exec(html)![1]!.split(" ");
    for (const name of ["bg-widget-head", "hover:bg-widget-hover", "motion-safe:transition-colors"]) expect(classes).toContain(name);
  });
  test("a folded small card is all band and keeps its fact", () => {
    expect(summary(tile(false))).toContain("bg-widget-head");
    expect(summary(tile(false))).toContain("newest.png");
  });
});

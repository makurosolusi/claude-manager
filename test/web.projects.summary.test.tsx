import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectsSummaryStrip } from "../src/web/components/project.summary.tsx";
import { CacheText } from "../src/web/components/projects.columns.tsx";
import type { ProjectsSummary } from "../src/web/lib/projects.view.ts";

// test-only fixture
const summary: ProjectsSummary = { live: 0, cost: 1425.44, prev: 0, delta: null, isNew: true, top: null, topShare: 0, cache: 0.994, spark: undefined };
const noop = () => {};
const strip = (aside?: { count: number; cost: number }) => renderToStaticMarkup(createElement(ProjectsSummaryStrip, {
  summary, period: "30 days", poorCache: 0, liveOn: false, costOn: false, poorOn: false, onLive: noop, onCost: noop, onTop: noop, onPoor: noop, aside, onShowAside: noop,
}));

describe("projects summary", () => {
  test("the spend tile says what the hidden folders spent, and pressing it shows them", () => {
    const html = strip({ count: 9, cost: 3343 });
    expect(html).toContain("in 9 hidden folders");
    expect(html).toContain("plus $3,343");
    expect(html).toContain('title="Show the temporary and removed folders"');
  });

  test("with nothing spent out of sight, the tile only sorts by cost", () => {
    for (const html of [strip(), strip({ count: 2, cost: 0 })]) {
      expect(html).not.toContain("hidden folder");
      expect(html).toContain("Click to sort by cost.");
    }
  });

  test("the change arrow is inline with its words, so it cannot sit alone on a line", () => {
    const html = renderToStaticMarkup(createElement(ProjectsSummaryStrip, {
      summary: { ...summary, prev: 0.97, delta: 146_000, isNew: false }, period: "30 days", poorCache: 0, liveOn: false, costOn: false, poorOn: false, onLive: noop, onCost: noop, onTop: noop, onPoor: noop,
    }));
    expect(html).toContain('<span class="whitespace-normal tabular-nums"');
    expect(html).toMatch(/class="[^"]*lucide-arrow-up[^"]* inline [^"]*"/);
    expect(html).toContain("from $0.97 vs prev. 30 days");
  });

  test("a good cache ratio has no colour; a bad one does", () => {
    expect(strip()).not.toContain("text-tone-success-fg");
    expect(renderToStaticMarkup(createElement(CacheText, { ratio: 0.99 }))).not.toContain("text-tone-");
    expect(renderToStaticMarkup(createElement(CacheText, { ratio: 0.2 }))).toContain("text-tone-danger-fg");
  });
});

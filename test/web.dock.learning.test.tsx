import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LearningStats } from "../src/learn/learn.types.ts";
import { LearningView, learningLines, learningVerdict,learningMeta, NOT_REPORTED } from "../src/web/components/workspace.dock.learning.tsx";
import { DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";

// test-only fixture: one fortnight's numbers
const stats = (over: Partial<{ [K in keyof LearningStats]: Partial<LearningStats[K]> }> = {}): LearningStats => ({
  at: "2026-12-19T12:00:00.000Z",
  owner: { captured: 4, repeats: 2, repeatsPrev: 5, activeGlobal: 1, waiting: 0, ...over.owner },
  lessons: { active: 12, injected: 30, hitsAfter: 2, recurRate: 0.08, ...over.lessons },
  workers: { acc: 0.92, accPrev: 0.88, n: 25, ...over.workers },
  brain: { live: 61, injectedChars: 1508, budgetChars: 2600, archived: 0, merged14d: 0, ...over.brain },
});
const text = (s: LearningStats) => renderToStaticMarkup(createElement(LearningView, { stats: s })).replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ");

describe("the Learning widget", () => {
  test("keeps its title", () => {
    expect(DOCK_CARD_TITLES.learning).toBe("Learning");
  });
  test("is also on the Memory page, without a link to the page it is on", async () => {
    expect(await Bun.file("src/web/pages/memory.page.tsx").text()).toContain("<LearningPanel onPage />");
    expect(renderToStaticMarkup(createElement(LearningView, { stats: stats(), onPage: true }))).not.toContain('href="#/memory"');
  });

  test("reads in plain words, with the earlier fortnight to compare", () => {
    const out = text(stats());
    expect(out).toContain("Learned 4 new things from you this fortnight");
    expect(out).toContain("Repeated mistakes 2 (was 5)");
    expect(out).toContain("Helpers' claims checked true 92% (was 88%) of 25 reports");
    expect(out).toContain("Memory 61 notes, uses 58% of its startup budget");
    expect(out).toContain("mistake came back after a lesson: 8%");
  });

  test("one sentence says what the numbers show, and the rows are folded under Details", () => {
    expect(learningVerdict(stats())).toEqual({ level: "good", title: "Your manager repeated 2 mistakes, 5 before" });
    expect(learningVerdict(stats({ owner: { repeats: 3, repeatsPrev: 0 } }))).toEqual({ level: "warn", title: "Your manager repeated 3 mistakes, 0 before" });
    const none = { repeats: 0, repeatsPrev: 0 };
    expect(learningVerdict(stats({ owner: none }))).toEqual({ level: "good", title: "Helpers' claims checked true: 92%, 88% before" });
    expect(learningVerdict(stats({ owner: none, workers: { accPrev: null } }))).toEqual({ level: "unknown", title: "Too early to say: nothing to compare yet" });
    const html = renderToStaticMarkup(createElement(LearningView, { stats: stats() }));
    expect(html).toContain("<details");
    expect(html).not.toContain("<details open");
    expect(html.indexOf("repeated 2 mistakes")).toBeLessThan(html.indexOf("<details"));
  });

  test("fewer repeats and more true claims both read as better; the reverse as worse", () => {
    const trends = (s: LearningStats) => Object.fromEntries(learningLines(s).map((l) => [l.label, l.trend]));
    expect(trends(stats())).toMatchObject({ "Repeated mistakes": "better", "Helpers' claims checked true": "better" });
    expect(trends(stats({ owner: { repeats: 6 }, workers: { acc: 0.8 } }))).toMatchObject({ "Repeated mistakes": "worse", "Helpers' claims checked true": "worse" });
    expect(trends(stats({ workers: { accPrev: null } }))["Helpers' claims checked true"]).toBeNull();
  });

  test("unknown numbers say not reported yet, never a blank or NaN", () => {
    const out = text(stats({ owner: { captured: 1 }, lessons: { hitsAfter: null, recurRate: null }, workers: { acc: null, accPrev: null, n: 0 }, brain: { injectedChars: null, budgetChars: null } }));
    expect(out).toContain("Learned 1 new thing from you");
    expect(out).toContain(`Helpers' claims checked true ${NOT_REPORTED}`);
    expect(out).toContain(`mistake came back after a lesson: ${NOT_REPORTED}`);
    expect(out).toContain(`startup use ${NOT_REPORTED}`);
    expect(out).not.toMatch(/NaN|null|undefined/);
  });

  test("the header counts what was learned, says it fills in by itself with nothing new, and is empty while unread", () => {
    expect(learningMeta(stats())).toBe("4 learned");
    expect(learningMeta(stats({ owner: { captured: 0 } }))).toBe("Nothing yet");
    expect(learningMeta(undefined)).toBe("");
  });

  test("long lines wrap inside a narrow dock, and the link is a phone-sized tap target", () => {
    const html = renderToStaticMarkup(createElement(LearningView, { stats: stats({ owner: { waiting: 12 }, brain: { archived: 340, merged14d: 27 } }) }));
    expect(html.match(/break-words/g)?.length).toBeGreaterThanOrEqual(learningLines(stats()).length * 2);
    expect(html).toContain("min-w-0");
    expect(html).toContain('href="#/memory"');
    expect(html).toContain("max-sm:min-h-11");
  });
});

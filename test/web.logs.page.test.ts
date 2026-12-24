import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { FeedChips }from "../src/web/components/activity.all.tsx";
import { FEED_SOURCES, type FeedSource } from "../src/web/lib/activity.feed.ts";
import { AUDIT_SPEC, auditHref } from "../src/web/lib/policy.audit.query.ts";
import { parseTableQuery } from "../src/web/lib/table.query.ts";
import { logsHrefFromActivity, logSource, LogSources } from "../src/web/pages/logs.page.tsx";

const q = (s: string) => new URLSearchParams(s);

test("the source lives in the hash and an unknown or missing one falls back to All", () => {
  expect(["all", "work", "notices", "decisions", "answers", "reminders", "x", ""].map((s) => logSource(q(`source=${s}`)))).toEqual(["all", "work", "notices", "decisions", "answers", "reminders", "all", "all"]);
  expect(logSource(q(""))).toBe("all");
  expect(logSource(q("tab=answers"))).toBe("answers"); // an old ?tab=<source> link
  expect(logSource(q("tab=notices"))).toBe("notices");
  expect(logSource(q("tab=bogus"))).toBe("all");
  expect(logSource(q("source=decisions&tab=answers"))).toBe("decisions");
});

test("old activity links map tab= to source= and keep the range; an unknown tab is What happened", () => {
  expect(logsHrefFromActivity(q(""))).toBe("#/logs?source=notices");
  expect(logsHrefFromActivity(q("tab=notices"))).toBe("#/logs?source=notices");
  expect(logsHrefFromActivity(q("tab=decisions"))).toBe("#/logs?source=decisions");
  expect(logsHrefFromActivity(q("tab=answers&range=7d"))).toBe("#/logs?source=answers&range=7d");
  expect(logsHrefFromActivity(q("tab=bogus&range=24h"))).toBe("#/logs?source=notices&range=24h");
});

test("source switch links: All has no source, the range is kept only for notices, filters stay on Logs", () => {
  const html = renderToStaticMarkup(createElement(LogSources, { source: "answers", range: "7d" }));
  expect(html).toContain('href="#/logs?source=answers" aria-current="page"');
  expect(html).toContain('href="#/logs"');
  expect(html).not.toContain("range=");
  expect(renderToStaticMarkup(createElement(LogSources, { source: "notices", range: "7d" }))).toContain('href="#/logs?source=notices&amp;range=7d"');
  expect(renderToStaticMarkup(createElement(LogSources, { source: "all", range: "7d" }))).toContain('href="#/logs" aria-current="page"');
  expect(html.match(/min-h-11/g)).toHaveLength(6);
  expect(html.indexOf(">All<")).toBeLessThan(html.indexOf(">Work<"));
  expect(html.indexOf(">Work<")).toBeLessThan(html.indexOf("What happened"));
  expect(auditHref(parseTableQuery(new URLSearchParams(), AUDIT_SPEC), "30d", "/logs", { source: "notices" })).toBe("#/logs?source=notices");
});

test("the tab names are in the owner's language", () => {
  const render = () => renderToStaticMarkup(createElement(LogSources, { source: "all", range: "7d" }));
  for (const label of ["Log source", ">All<", ">Work<", ">What happened<", ">Manager decisions<", ">Your answers<", ">Reminders<"]) expect(render()).toContain(label);
  setCurrentLang("id");
  try {
    for (const label of ["Sumber catatan", ">Semua<", ">Kerja<", ">Yang terjadi<", ">Keputusan manajer<", ">Jawaban Anda<", ">Pengingat<"]) expect(render()).toContain(label);
  } finally {
    setCurrentLang("en");
  }
});

test("the source chips are pressed buttons with 44 px targets below sm", () => {
  const render = (shown: FeedSource[]) => renderToStaticMarkup(createElement(FeedChips, { shown, onToggle: () => {}, onAll: () => {} }));
  const html = render(["notices", "answers"]);
  expect(html).toContain('role="group" aria-label="Show"');
  for (const label of ["All", "Work", "What happened","Decisions", "Answers", "Reminders"]) expect(html).toContain(label);
  expect(html.indexOf(">All<")).toBeLessThan(html.indexOf("What happened"));
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
  expect(html.match(/aria-pressed="false"/g)).toHaveLength(4);
  expect(html.match(/min-h-11 [^"]*sm:min-h-8/g)).toHaveLength(6);
  expect(html).toContain("flex-wrap");
  // no ?show=: only All is pressed
  const none = render([...FEED_SOURCES]);
  expect(none.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(none).toMatch(/aria-pressed="true"[^>]*>[^<]*All</);
  expect(none.match(/aria-pressed="false"/g)).toHaveLength(5);
});

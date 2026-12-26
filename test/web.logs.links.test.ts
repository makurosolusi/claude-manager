import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TimelinePanel } from "../src/web/components/manager.timeline.tsx";
import { PastAnswersLink } from "../src/web/pages/managers.needs.page.tsx";
import { PolicyPage } from "../src/web/pages/policy.page.tsx";

const props = { since: "2026-11-01T00:00:00.000Z", range: "7d" as const, dataVersion: 0, params: new URLSearchParams() };

test("Protection links to Logs and no longer embeds the log views", () => {
  const html = renderToStaticMarkup(createElement(PolicyPage, props));
  expect(html).toContain('href="#/logs"');
  expect(html).toContain("See it in Activity");
  expect(html).not.toContain("what-happened");
});

test("Needs you links past answers to Logs", () => {
  const html = renderToStaticMarkup(createElement(PastAnswersLink));
  expect(html).toContain('href="#/logs?source=answers"');
});

test("manager timeline links to all decisions in Logs", () => {
  const html = renderToStaticMarkup(createElement(TimelinePanel, { managerId: "m1", brainKey: null, approvals: [], deviceNames: {}, tick: 0 } as never));
  expect(html).toContain('href="#/logs?source=decisions"');
  expect(html).toContain("See all in Logs");
});

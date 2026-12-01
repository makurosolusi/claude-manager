import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AUDIT_SPEC, auditHref } from "../src/web/lib/policy.audit.query.ts";
import { parseTableQuery } from "../src/web/lib/table.query.ts";
import { logsHrefFromActivity, logSource, LogSources } from "../src/web/pages/logs.page.tsx";

const q = (s: string) => new URLSearchParams(s);

test("the source lives in the hash and an unknown or missing one falls back to notices", () => {
  expect(["notices", "decisions", "answers", "reminders", "x", ""].map((s) => logSource(q(`source=${s}`)))).toEqual(["notices", "decisions", "answers", "reminders", "notices", "notices"]);
  expect(logSource(q(""))).toBe("notices");
  expect(logSource(q("tab=answers"))).toBe("notices");
});

test("old activity links map tab= to source= and keep the range", () => {
  expect(logsHrefFromActivity(q(""))).toBe("#/logs");
  expect(logsHrefFromActivity(q("tab=notices"))).toBe("#/logs");
  expect(logsHrefFromActivity(q("tab=decisions"))).toBe("#/logs?source=decisions");
  expect(logsHrefFromActivity(q("tab=answers&range=7d"))).toBe("#/logs?source=answers&range=7d");
  expect(logsHrefFromActivity(q("tab=bogus&range=24h"))).toBe("#/logs?range=24h");
});

test("source switch links keep the range only for notices, and filters stay on Logs", () => {
  const html = renderToStaticMarkup(createElement(LogSources, { source: "answers", range: "7d" }));
  expect(html).toContain('href="#/logs?source=answers" aria-current="page"');
  expect(html).not.toContain("range=");
  expect(renderToStaticMarkup(createElement(LogSources, { source: "notices", range: "7d" }))).toContain('href="#/logs?range=7d"');
  expect(html.match(/min-h-11/g)).toHaveLength(4);
  expect(auditHref(parseTableQuery(new URLSearchParams(), AUDIT_SPEC), "30d", "/logs")).toBe("#/logs");
});

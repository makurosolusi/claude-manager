import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { AUDIT_SPEC, auditHref } from "../src/web/lib/policy.audit.query.ts";
import { parseTableQuery } from "../src/web/lib/table.query.ts";
import { logHref, logsHrefFromActivity, logSource, LogSources } from "../src/web/pages/logs.page.tsx";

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

test("one row of source filters: All has no source, the range is kept only for notices, filters stay on Logs", () => {
  const html = renderToStaticMarkup(createElement(LogSources, { source: "answers", range: "7d" }));
  expect(logHref("answers", "7d")).toBe("#/logs?source=answers");
  expect(logHref("notices", "7d")).toBe("#/logs?source=notices&range=7d");
  expect(logHref("all", "7d")).toBe("#/logs");
  expect(html.match(/role="group"/g)).toHaveLength(1);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html).toMatch(/aria-pressed="true"[^>]*>Your answers</);
  expect(html.match(/<button/g)).toHaveLength(6);
  expect(html.indexOf(">All<")).toBeLessThan(html.indexOf(">Work<"));
  expect(html.indexOf(">Work<")).toBeLessThan(html.indexOf("What happened"));
  expect(auditHref(parseTableQuery(new URLSearchParams(), AUDIT_SPEC), "30d", "/logs", { source: "notices" })).toBe("#/logs?source=notices");
});

test("the tab names are in the owner's language", () => {
  const render = () => renderToStaticMarkup(createElement(LogSources, { source: "all", range: "7d" }));
  for (const label of ["Log source", ">All<", ">Work<", ">What happened<", ">Manager decisions<", ">Your answers<", ">Reminders<"]) expect(render()).toContain(label);
  setCurrentLang("id");
  try {
    for (const label of ["Sumber catatan", ">Semua<", ">Kerja<", ">Yang terjadi<", ">Keputusan manager<", ">Jawaban Anda<", ">Pengingat<"]) expect(render()).toContain(label);
  } finally {
    setCurrentLang("en");
  }
});

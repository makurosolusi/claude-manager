import { afterEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DataTable } from "../src/web/components/data.table.tsx";
import { DECISION_COLUMNS, decisionFacets, noDecisions } from "../src/web/components/policy.decisions.tsx";
import { DECISION_BADGE, fetchDecisions, managerLabel, riskFlags, type DecisionRecord } from "../src/web/lib/decisions.client.ts";
import { decisionFilters, decisionsHref, DECISIONS_SPEC, matchesQuery } from "../src/web/lib/decisions.query.ts";
import { parseTableQuery } from "../src/web/lib/table.query.ts";
import { TONE_CLASSES } from "../src/web/lib/color.tokens.ts";

const rec = (over: Partial<DecisionRecord>): DecisionRecord => ({
  id: crypto.randomUUID(), at: "2026-11-29T08:00:00.000Z", project: "/work/acme/app", managerId: "1a2b3c4d-0000-0000-0000-000000000000", worker: "coder",
  summary: "bun run migrate", decision: "granted", reason: "the brief asks for the migration",
  riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" }, ...over,
});
const state = (qs: string) => parseTableQuery(new URLSearchParams(qs), DECISIONS_SPEC);
const table = (rows: DecisionRecord[]) => renderToStaticMarkup(createElement(DataTable<DecisionRecord>, { label: "Manager decisions", rows, columns: DECISION_COLUMNS, rowKey: (r) => r.id, empty: noDecisions() }));

test("empty state", () => {
  expect(table([])).toContain(noDecisions());
});

test("columns are When, Who, Project, What, Outcome; the row shows who, what, why and risk", () => {
  const items = (Object.keys(DECISION_BADGE) as DecisionRecord["decision"][]).map((decision, i) => rec({ decision, worker: `w${i}` }));
  items.push(rec({ sessionId: "interactive", managerId: undefined, riskCheck: { reversible: false, outsideProject: true, touchesSecrets: true, risk: "high" } }));
  const html = table(items);
  for (const h of ["When", "Who", "Project", "What", "Outcome"]) expect(html).toContain(h);
  for (const b of Object.values(DECISION_BADGE)) {
    expect(html).toContain(b.label);
    expect(html).toContain(TONE_CLASSES[b.tone].badge.split(" ")[0]!);
  }
  expect(html).toContain("acme/app");
  expect(html).toContain("Manager 1a2b3c4d");
  expect(html).toContain("Main session");
  expect(html).toContain("bun run migrate");
  expect(html).toContain("the brief asks for the migration");
  expect(html).toContain("High risk");
  expect(html).toContain("can&#x27;t undo, outside project, secrets");
  expect(html).toMatch(/<time dateTime="2026-11-29T08:00:00.000Z" title="[^"]+"/);
});

test("labels", () => {
  expect(DECISION_BADGE.granted.tone).toBe("success");
  expect(DECISION_BADGE.declined.tone).toBe("danger");
  expect(DECISION_BADGE["did-it-myself"].tone).toBe("neutral");
  expect(DECISION_BADGE["escalated-to-owner"].tone).toBe("warning");
  expect(managerLabel({ sessionId: "interactive" })).toBe("Main session");
  expect(riskFlags({ reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" })).toBe("");
});

test("filters round-trip through the URL and deep-link under any page path", () => {
  const s = state("source=decisions&project=/work/acme/app&decision=declined&q=migrate");
  expect(s.filters).toEqual({ project: ["/work/acme/app"], decision: ["declined"] });
  expect(decisionFilters(s)).toEqual({ project: "/work/acme/app", decision: "declined" });
  const href = decisionsHref(s, "/logs", { source: "decisions" });
  expect(href.startsWith("#/logs?")).toBe(true);
  const back = state(href.split("?")[1]!);
  expect(back).toEqual(s);
  expect(new URLSearchParams(href.split("?")[1]).get("source")).toBe("decisions");
  expect(decisionsHref(state(""), "/logs")).toBe("#/logs");
  expect(state("decision=maybe").filters.decision).toEqual([]);
});

test("facets: project and outcome, single-select, counts from loaded rows", () => {
  const picks: unknown[] = [];
  const items = [rec({}), rec({ decision: "declined" }), rec({ project: "/work/other" })];
  const facets = decisionFacets(state("decision=granted"), items, ["/work/acme/app", "/work/other"], (p) => picks.push(p));
  expect(facets.map((f) => f.label)).toEqual(["Project", "Outcome"]);
  expect(facets[0]!.options.map((o) => o.count)).toEqual([2, 1]);
  expect(facets[1]!.selected).toEqual(["granted"]);
  expect(facets[1]!.options.find((o) => o.value === "declined")!.count).toBe(1);
  facets[1]!.onChange(["granted", "declined"]);
  expect(picks).toEqual([{ filters: { project: [], decision: ["declined"] } }]);
});

test("search matches loaded rows by worker, project, command and reason", () => {
  expect(matchesQuery(rec({}), "MIGRATE")).toBe(true);
  expect(matchesQuery(rec({}), "acme")).toBe(true);
  expect(matchesQuery(rec({ summary: undefined }), "nothing-like-this")).toBe(false);
  expect(matchesQuery(rec({}), "  ")).toBe(true);
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test("Load more asks for the next page with the cursor and the active filters", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (u: string | URL | Request) => {
    urls.push(String(u));
    return Response.json({ items: [rec({})], next: 7 });
  }) as typeof fetch;
  const page = await fetchDecisions({ project: "/work/acme/app", decision: "declined" }, 42);
  expect(page.next).toBe(7);
  const q = new URL(urls[0]!, "http://x").searchParams;
  expect(q.get("before")).toBe("42");
  expect(q.get("project")).toBe("/work/acme/app");
  expect(q.get("decision")).toBe("declined");
});

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { SessionListRow } from "../src/server/dashboard.types.ts";
import { costShare, isOutlier, mixNote, OUTLIER_MIN_SESSIONS, sessionsCsv, stepRow } from "../src/web/lib/sessions.view.ts";
import { panelHref, parseSessionsQuery, patchSessions, sessionsHref, summaryApi } from "../src/web/lib/sessions.query.ts";
import { daySpecs, GroupLabel, ROLE_SHARE } from "../src/web/pages/sessions.groups.tsx";
import type { DayGroup } from "../src/web/lib/sessions.day.ts";

// test-only rows
const row = (o: Partial<SessionListRow> = {}): SessionListRow => ({
  id: "s1", title: "Fix login", project_cwd: "/w/web", git_branch: null, main_agent: null, first_ts: null, last_ts: null, agents: 0, model: "claude-opus-5-5", models: 1, rerouted: 0,
  requests: 10, input: 1, output: 2, cache_read: 3, cache_write: 4, cost_usd: 1.5, unpriced: 0, archived: false, archived_reason: null, title_source: "claude", workers: [], mix: [], ...o,
});
const parse = (qs: string) => parseSessionsQuery(new URLSearchParams(qs));

describe("outlier flag", () => {
  test("over a quarter of the period's spend, with enough sessions to compare", () => {
    expect(isOutlier(1863, 2000, 346)).toBe(true);
    expect(isOutlier(400, 2000, 346)).toBe(false); // 20%
    expect(isOutlier(1863, 2000, OUTLIER_MIN_SESSIONS - 1)).toBe(false); // one of two: a big share is normal
    expect(isOutlier(5, 0, 10)).toBe(false);
  });
  test("costShare is clamped to 0..1", () => {
    expect([costShare(1, 4), costShare(9, 4), costShare(-1, 4), costShare(1, 0)]).toEqual([0.25, 1, 0, 0]);
  });
});

test("mixNote explains the model mix and routing", () => {
  const note = mixNote([{ model: "claude-opus-5-5", requests: 8 }, { model: "claude-haiku-4-5", requests: 2 }], 10, 3);
  expect(note).toContain("opus-5-5 80.0%");
  expect(note).toContain("haiku-4-5 20.0%");
  expect(note).toContain("3 of 10 requests were routed");
  expect(mixNote([{ model: "claude-opus-5-5", requests: 10 }], 10, 0)).toBe("");
});

test("j/k step clamps at both ends and starts from the right edge", () => {
  expect([stepRow(3, -1, "j"), stepRow(3, -1, "k"), stepRow(3, 2, "j"), stepRow(3, 0, "k"), stepRow(3, 1, "j"), stepRow(0, -1, "j")]).toEqual([0, 2, 2, 0, 2, -1]);
});

test("CSV export quotes, escapes and defuses formulas", () => {
  const csv = sessionsCsv([row({ title: 'Say "hi", then\nleave' }), row({ id: "s2", title: "=HYPERLINK(1)", main_agent: "coder", archived: true })]);
  const lines = csv.split("\r\n");
  expect(lines[0]).toBe("id,title,project,role,model,requests,input,output,cache_read,cache_write,cost_usd,first_ts,last_ts,archived");
  expect(csv).toContain('"Say ""hi"", then\nleave"');
  expect(lines.at(-1)).toBe("s2,'=HYPERLINK(1),/w/web,coder,claude-opus-5-5,10,1,2,3,4,1.5,,,true");
  const more = sessionsCsv([row({ title: "\tcmd", cost_usd: -2 }), row({ title: "\rcmd" })]).split("\r\n");
  expect(more[1]).toStartWith("s1,'\tcmd,");
  expect(more[1]).toContain(",-2,"); // numbers are data, never prefixed
  expect(more[2]).toStartWith('s1,"\'\rcmd"');
});

test("role group headers say their totals are the role's share", () => {
  const html = renderToStaticMarkup(<GroupLabel by="role" value="coder" />);
  expect(html).toContain(ROLE_SHARE.replace("'", "&#x27;"));
  expect(html).toContain("coder");
});

describe("URL state", () => {
  test("the side panel is deep-linked as open=<id> and survives other changes", () => {
    const s = parse("open=abc&page=3&q=x");
    expect(s.open).toBe("abc");
    expect(sessionsHref(s, "30d")).toContain("open=abc");
    expect(patchSessions(s, { q: "y" }).open).toBe("abc");
    expect(patchSessions(s, { open: undefined }).open).toBeUndefined();
  });
  test("opening and closing the panel keeps the page and filters", () => {
    const s = parse("page=3&q=x&project=%2Fw");
    expect(panelHref(s, "id 1", "7d")).toBe("#/sessions?range=7d&q=x&page=3&project=%2Fw&open=id+1");
    expect(panelHref({ ...s, open: "id" }, undefined, "30d")).not.toContain("open=");
  });
  test("role grouping and a saved view round-trip through the URL", () => {
    const s = parse("group=role&sort=cost&dir=asc&archived=only&status=live");
    expect(s).toMatchObject({ group: "role", sort: "cost", dir: "asc", archived: true });
    expect(parse(sessionsHref(s, "30d").split("?")[1]!)).toEqual(s);
  });
  test("summaryApi sends the list's filters and the viewer's offset, never sort or page", () => {
    const { path, query } = summaryApi("2026-01-01", parse("project=%2Fw&page=2&sort=cost&archived=only"), "7d", -300);
    expect(path).toBe("/api/sessions/summary");
    expect(query).toMatchObject({ project: ["/w"], archived: "only", tz: -300 });
    expect([query.sort, query.page, query.by]).toEqual([undefined, undefined, undefined]);
  });
});

describe("day group headers", () => {
  const day = (rows: SessionListRow[]): DayGroup<SessionListRow> => ({ key: "2026-12-05", label: "Today", short: "Dec 5", rows, cost: 1, unpriced: 0 });
  const spec = (rows: SessionListRow[], count: number) =>
    daySpecs([day(rows)], { collapsed: [], toggle: () => {}, totals: new Map([["2026-12-05", { key: "2026-12-05", count, cost_usd: 1863.07, unpriced: 0 }]]) })[0]!;
  test("say 'Today · 1 session · $1,863.07' from the true totals, no count pill, no 'on this page'", () => {
    const s = spec([row()], 1);
    const html = renderToStaticMarkup(<>{s.label}</>);
    expect(html).toContain("Today");
    expect(html).toContain("1 session");
    expect(html).toContain("$1,863.07");
    expect(html).not.toContain("on this page");
    expect([s.hideCount, s.count, s.footer]).toEqual([true, 1, undefined]);
  });
  test("a day split across pages says 'Showing N of M'", () => {
    const s = spec([row(), row({ id: "s2" })], 12);
    expect(s.count).toBe(12);
    expect(String(s.footer)).toStartWith("Showing 2 of 12");
  });
});

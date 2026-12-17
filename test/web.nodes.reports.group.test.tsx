import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PaginatedList } from "../src/web/components/paginated.list.tsx";
import { REPORTS_PAGE, ReportRow } from "../src/web/components/remote.reports.tsx";
import type { ReportView } from "../src/nodes/nodes.view.types.ts";
import { dayLabel, groupReports } from "../src/web/lib/nodes.reports.group.ts";

const DAY = 86_400_000;
const NOW = new Date(2026, 5, 15, 12, 0, 0).getTime(); // test-only clock, local noon
const rep = (id: string, over: Partial<ReportView> = {}): ReportView =>
  ({ id, kind: "done", title: "Deploy finished", body: "", refs: [], createdAt: NOW - 1000, ackedAt: NOW, from: "office", ...over });

describe("groupReports", () => {
  test("neighbours with the same read state, kind, title and sender become one x N group", () => {
    const g = groupReports([rep("a"), rep("b"), rep("c"), rep("d", { title: "Other" })], NOW);
    expect(g.map((x) => [x.head.id, x.count, x.ids])).toEqual([["a", 3, ["a", "b", "c"]], ["d", 1, ["d"]]]);
  });
  test("reports are not merged across read state, kind or sender, nor when something sits between them", () => {
    const g = groupReports([rep("a", { ackedAt: null }), rep("b"), rep("c", { kind: "ask" }), rep("d", { from: "other" }), rep("e"), rep("f", { title: "x" }), rep("g")], NOW);
    expect(g.map((x) => x.count)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });
  test("a day label starts each day of handled reports; unread groups carry none", () => {
    const g = groupReports([
      rep("u", { ackedAt: null, title: "u" }),
      rep("t1", { title: "1" }), rep("t2", { title: "2" }),
      rep("y1", { title: "3", createdAt: NOW - DAY }),
      rep("o1", { title: "4", createdAt: NOW - 5 * DAY }),
    ], NOW);
    expect(g.map((x) => x.day)).toEqual([undefined, "Today", undefined, "Yesterday", "10 Jun"]);
  });
  test("dayLabel adds the year for another year", () => {
    expect(dayLabel(NOW - 400 * DAY, NOW)).toMatch(/2025$/);
  });
});

describe("report rows and pagination", () => {
  test("a repeated group shows its x N badge and a day header; a single one shows neither", () => {
    const [g] = groupReports([rep("a"), rep("b")], NOW);
    const out = renderToStaticMarkup(<ul><ReportRow g={g!} now={NOW} busy={false} onAck={() => {}} /></ul>);
    expect(out).toContain("×2");
    expect(out).toContain("Today");
    const [one] = groupReports([rep("c", { createdAt: NOW - DAY })], NOW);
    const single = renderToStaticMarkup(<ul><ReportRow g={{ ...one!, day: undefined }} now={NOW} busy={false} onAck={() => {}} /></ul>);
    expect(single).not.toContain("×");
    expect(single).not.toContain("Today");
  });
  test("an unread group offers Done for the whole group", () => {
    const [g] = groupReports([rep("a", { ackedAt: null }), rep("b", { ackedAt: null })], NOW);
    expect(g!.ids).toEqual(["a", "b"]);
    expect(renderToStaticMarkup(<ul><ReportRow g={g!} now={NOW} busy={false} onAck={() => {}} /></ul>)).toContain("Mark done: Deploy finished");
  });
  test("40 distinct reports show 20 rows and a Show more footer", () => {
    const groups = groupReports(Array.from({ length: 40 }, (_, i) => rep(`r${i}`, { title: `T${i}` })), NOW);
    const out = renderToStaticMarkup(<ul><PaginatedList items={groups} pageSize={REPORTS_PAGE} noun="reports" inList render={(g) => <li key={g.head.id}>{g.head.title}</li>} /></ul>);
    expect(REPORTS_PAGE).toBe(20);
    expect(out.match(/<li>T\d+<\/li>/g)).toHaveLength(20);
    expect(out).toContain("Showing 20 of 40 reports");
  });
});

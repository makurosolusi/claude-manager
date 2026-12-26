import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { LiveSession } from "../src/server/dashboard.types.ts";
import { ClientTable } from "../src/web/components/client.table.tsx";
import { liveColumns } from "../src/web/components/live.columns.tsx";
import type { TableView } from "../src/web/lib/use.table.view.ts";

const view = (page: number) => ({
  state: { q: "", filters: {}, group: "none", sort: "a", dir: "asc", page, size: 25 }, hidden: [], closed: new Set(), density: "comfortable",
  viewProps: { columns: [], onToggle: () => {}, density: "comfortable", onDensity: () => {} },
}) as unknown as TableView;

const draw = (total: number, hide?: boolean, page = 1) => {
  const rows = Array.from({ length: total }, (_, i) => String(i));
  return renderToStaticMarkup(
    <ClientTable
      label="Things" noun="things" empty="none" view={view(page)} columns={[{ id: "a", header: "A", cell: (r: string) => r }]} facets={[]} searchPlaceholder="Search"
      grouping={{ options: [], of: () => ({ key: "", label: "" }), totals: () => ({}) }} result={{ filtered: rows, page: rows.slice(0, 25) }}
      hideSinglePageCount={hide} rowKey={(r) => r} rowHref={(r) => r} loading={false} onRetry={() => {}}
    />,
  );
};

test("the count under one page is hidden only on request; more pages keep their pagination", () => {
  expect(draw(2)).toContain("2 things");
  expect(draw(2, true)).not.toContain("2 things");
  expect(draw(30, true)).toContain("Showing 1–25 of 30");
  // Past the end after the data shrank: it stays, so it can move the view back.
  expect(draw(2, true, 3)).toContain("2 things");
});

test("a Live row's lines are one box, so the phone's flex row link cannot set them side by side", () => {
  const session = { id: "s1", title: "A chat", project_cwd: "/a/b", model: "claude-opus-4-7", last_ts: "2026-12-26T12:00:00Z" } as unknown as LiveSession;
  const html = renderToStaticMarkup(<>{liveColumns(Date.parse(session.last_ts!), [], () => "Second line")[0]!.cell(session)}</>);
  expect(html).toStartWith('<span class="block w-full min-w-0">');
  expect(html).toEndWith("Second line</span></span>");
});

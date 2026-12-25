import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OverviewTable } from "../src/web/components/work.overview.page.tsx";
import type { OverviewRow } from "../src/web/lib/work.overview.ts";

const row = (over: Partial<OverviewRow> = {}): OverviewRow => ({ key: "a", machine: "This machine", remote: false, managerId: "a", name: "Asep", project: "web", board: null, href: null, ...over });
const draw = (rows: OverviewRow[]) => renderToStaticMarkup(<OverviewTable rows={rows} />);

test("the Machine column and phone line show only when some row is on another machine", () => {
  const local = draw([row()]);
  expect(local).not.toContain("Machine");
  expect(local).not.toContain("This machine");
  const mixed = draw([row(), row({ key: "b", remote: true, machine: "lab" })]);
  expect(mixed).toContain("Machine");
  expect(mixed).toContain("This machine");
});

test("the Debt help opens from a button, and a missing value is a dash with a spoken word", () => {
  const out = draw([row()]);
  expect(out).toMatch(/<button[^>]*popover[Tt]arget/);
  expect(out).toContain("What is Debt?");
  expect(out).toContain('–</span><span class="sr-only">Unknown</span>');
});

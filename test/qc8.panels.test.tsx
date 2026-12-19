import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { toastBoxClass } from "../src/web/components/toaster.tsx";
import { TeamCard } from "../src/web/components/workspace.dock.team.tsx";
import { useListKeys } from "../src/web/lib/list.keys.ts";

// QC batch 8 (main 1eddd70d), run in a real browser on an isolated dashboard. Each test pins one measured failure and fails on purpose
// until the product is fixed.

// FAIL Reminders panel, add a repeating reminder: the success toast ("Repeating reminder added (every week, until 19 Mar)") is placed with
// `inset-x-3` but also `w-full`, so below sm it starts at x=13 and ends at x=291 in a 280 px panel (11 px past the edge, its right border
// cut off). From sm up it is a fixed `sm:w-96` (384 px) in a panel whose minimum width is 320 px (MIN_W), so it overflows the left edge.
test("a toast placed in a panel is bounded by the panel (never wider than its box)", () => {
  const cls = toastBoxClass(false, "panel");
  expect(cls).toMatch(/max-w-/);
  expect(cls).not.toMatch(/(^|\s)w-full(\s|$)/); // w-full + inset-x-3 = 100% + 12 px
});

// FAIL Reminders panel (D, S) and Notes panel (P): after the key acts, the row is re-rendered (done: gone; pinned: moved to the top) and
// focus falls to <body>, so J/K and the next D/S/P do nothing until the owner clicks a row again. Focus should land on a neighbouring row.
test("after a row key (D/S/P/R) acts, focus moves to a row so J/K keep working", async () => {
  const focused: string[] = [];
  const mk = (id: string) => {
    const row: Record<string, unknown> = { id, focus: () => focused.push(id), getAttribute: () => id };
    row.closest = (sel: string) => (sel.startsWith("[data-key-row") ? row : null);
    return row;
  };
  const rows = ["a", "b", "c"].map(mk);
  let acted = "";
  const keys = useListKeys({ keys: { d: (id) => { acted = id; } } });
  keys.listProps.onKeyDown({
    key: "d", target: rows[1], currentTarget: { querySelectorAll: () => rows }, preventDefault: () => {},
    ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false,
  } as never);
  expect(acted).toBe("b");
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  expect(focused.length).toBeGreaterThan(0);
  expect(focused).not.toContain("b"); // the acted row may be gone; a neighbour takes focus
});

// FAIL Jobs panel at 280 and 390 px (sheet): the job's title link (the only way to open the job by touch) measures 186x20 px; targets are 44 px below sm.
test("the Jobs panel's job title link has a 44 px tap target on a phone", async () => {
  const src = await Bun.file("src/web/components/jobs.float.list.tsx").text();
  const cls = /<a href=\{hashHref\(`\/jobs\/\$\{j\.id\}`\)\} className="([^"]*)"/.exec(src)?.[1] ?? "";
  expect(cls).not.toBe("");
  expect(cls).toMatch(/max-sm:min-h-(touch|11)/);
});

// LOW: Team widget with 8 bots shows "Show more (3 left)" twice once opened: under the faces row (below the expanded list) and in the list.
test("the Team widget offers one Show more for its bots, not two", () => {
  const bots = Array.from({ length: 8 }, (_, i) => ({ name: `bot${i}`, job: "", model: "m", state: "idle" })) as never;
  const team = { id: "default", name: "Default", purpose: "", roster: [], icon: null, color: null } as never;
  const html = renderToStaticMarkup(<TeamCard team={team} bots={bots} managerId="m1" workers={null} readOnly />);
  expect(html.match(/Show more/g)?.length).toBe(1);
});

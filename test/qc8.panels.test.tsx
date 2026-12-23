import { expect, test } from "bun:test";
import { useListKeys } from "../src/web/lib/list.keys.ts";

// QC batch 8 (main 1eddd70d), run in a real browser on an isolated dashboard. Each test pins one measured failure and fails on purpose
// until the product is fixed.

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
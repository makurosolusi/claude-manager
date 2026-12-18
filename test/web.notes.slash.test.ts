import { describe, expect, test } from "bun:test";
import { filterSlash, SLASH_ITEMS, stepSlash } from "../src/web/lib/notes.slash.ts";
import { menuPlace } from "../src/web/components/notes.slash.menu.tsx";

const ids = (q: string) => filterSlash(q).map((i) => i.id);

describe("slash menu items", () => {
  test("offers headings, lists, checklist, table, quote, code, divider and image", () => {
    expect(SLASH_ITEMS.map((i) => i.id)).toEqual(["h1", "h2", "h3", "bullet", "numbered", "todo", "quote", "code", "table", "divider", "image"]);
  });
  test("an empty query shows everything", () => {
    expect(ids("")).toHaveLength(SLASH_ITEMS.length);
  });
  test("typing narrows by label first and then by keyword", () => {
    expect(ids("head")).toEqual(["h1", "h2", "h3"]);
    expect(ids("tab")).toEqual(["table"]);
    expect(ids("check")).toEqual(["todo"]);
    expect(ids("task")).toEqual(["todo"]); // a keyword, not in the label
    expect(ids("xyz")).toEqual([]);
  });
  test("matching ignores case and starts at any word of the label", () => {
    expect(ids("LIST")).toEqual(["bullet", "numbered"]);
  });
  test("arrow keys wrap around the list", () => {
    expect(stepSlash(0, "ArrowUp", 3)).toBe(2);
    expect(stepSlash(2, "ArrowDown", 3)).toBe(0);
    expect(stepSlash(1, "ArrowDown", 0)).toBe(0);
  });
  test("the menu opens below the caret, above it near the bottom, and stays inside the window", () => {
    const win = { width: 400, height: 800 };
    const rect = (top: number, left: number) => ({ top, bottom: top + 20, left }) as DOMRect;
    expect(menuPlace(rect(100, 50), win)).toEqual({ top: 124, left: 50 });
    expect(menuPlace(rect(700, 50), win).top).toBeLessThan(700);
    expect(menuPlace(rect(100, 390), win).left).toBe(400 - 288 - 8);
  });
});

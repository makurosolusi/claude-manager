import { describe, expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { filterSlash, slashItems, stepSlash } from "../src/web/lib/notes.slash.ts";
import { menuPlace } from "../src/web/components/notes.slash.menu.tsx";

const ids = (q: string) => filterSlash(q).map((i) => i.id);

describe("slash menu items", () => {
  test("offers headings, lists, checklist, table, quote, code, divider and image", () => {
    expect(slashItems().map((i) => i.id)).toEqual(["h1", "h2", "h3", "bullet", "numbered", "todo", "quote", "code", "table", "divider", "image"]);
  });
  test("an empty query shows everything", () => {
    expect(ids("")).toHaveLength(slashItems().length);
  });
  test("in Indonesian the labels are translated, and both the new and the English words find the item", () => {
    setCurrentLang("id");
    try {
      expect(slashItems()[0]).toMatchObject({ id: "h1", label: "Judul 1" });
      expect(ids("tabel")).toEqual(["table"]);
      expect(ids("table")).toEqual(["table"]);
    } finally { setCurrentLang("en"); }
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

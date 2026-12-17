import { describe, expect, test } from "bun:test";
import { DEFAULT_SORT, formatSize, loadSort, pickSort, saveSort, sortItems, SORT_STORAGE_KEY, type Sort } from "../src/web/lib/files.sort.ts";
import type { TreeItem } from "../src/web/lib/workspace.files.ts";
import { flagsOf, octalOf } from "../src/web/lib/files.info.ts";

const f = (name: string, size: number, mtime: string): TreeItem => ({ name, path: name, kind: "file", size, mtime });
const d = (name: string, mtime = "2024-01-01T00:00:00Z"): TreeItem => ({ name, path: name, kind: "dir", size: null, mtime });
const names = (items: TreeItem[]) => items.map((i) => i.name);
const items = [f("b.txt", 300, "2024-03-01T00:00:00Z"), d("zdir", "2024-01-05T00:00:00Z"), f("a.txt", 5000, "2024-01-01T00:00:00Z"), d("adir", "2024-06-01T00:00:00Z"), f("c10.txt", 20, "2024-02-01T00:00:00Z"), f("c2.txt", 20, "2024-05-01T00:00:00Z")];

describe("sortItems", () => {
  test("name ascending: folders first, numeric-aware", () => {
    expect(names(sortItems(items, DEFAULT_SORT))).toEqual(["adir", "zdir", "a.txt", "b.txt", "c2.txt", "c10.txt"]);
  });
  test("name descending keeps folders first", () => {
    expect(names(sortItems(items, { key: "name", dir: "desc" }))).toEqual(["zdir", "adir", "c10.txt", "c2.txt", "b.txt", "a.txt"]);
  });
  test("size ascending and descending, ties by name, folders still first", () => {
    expect(names(sortItems(items, { key: "size", dir: "asc" }))).toEqual(["adir", "zdir", "c2.txt", "c10.txt", "b.txt", "a.txt"]);
    expect(names(sortItems(items, { key: "size", dir: "desc" })).slice(2)).toEqual(["a.txt", "b.txt", "c2.txt", "c10.txt"]);
  });
  test("modified sorts folders among themselves by date too", () => {
    expect(names(sortItems(items, { key: "modified", dir: "asc" }))).toEqual(["zdir", "adir", "a.txt", "c10.txt", "b.txt", "c2.txt"]);
    expect(names(sortItems(items, { key: "modified", dir: "desc" }))).toEqual(["adir", "zdir", "c2.txt", "b.txt", "c10.txt", "a.txt"]);
  });
  test("does not change its input", () => {
    const copy = [...items];
    sortItems(items, { key: "size", dir: "desc" });
    expect(items).toEqual(copy);
  });
});

describe("persistence and picking", () => {
  const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
  test("a saved choice is loaded back", () => {
    const s = memory();
    const sort: Sort = { key: "size", dir: "desc" };
    saveSort(sort, s);
    expect(loadSort(s)).toEqual(sort);
  });
  test("nothing, garbage or an unknown key gives the default", () => {
    const s = memory();
    expect(loadSort(s)).toEqual(DEFAULT_SORT);
    s.setItem(SORT_STORAGE_KEY, "{not json");
    expect(loadSort(s)).toEqual(DEFAULT_SORT);
    s.setItem(SORT_STORAGE_KEY, JSON.stringify({ key: "color", dir: "asc" }));
    expect(loadSort(s)).toEqual(DEFAULT_SORT);
  });
  test("a storage that throws does not break saving", () => {
    expect(() => saveSort(DEFAULT_SORT, { setItem: () => { throw new Error("full"); } })).not.toThrow();
  });
  test("picking the same key flips the direction, a new key starts ascending", () => {
    expect(pickSort({ key: "name", dir: "asc" }, "name")).toEqual({ key: "name", dir: "desc" });
    expect(pickSort({ key: "name", dir: "desc" }, "size")).toEqual({ key: "size", dir: "asc" });
  });
});

describe("formatSize and octal", () => {
  test("human sizes", () => {
    expect([0, 999, 1024, 1536, 10 * 1024, 5 * 1024 ** 2, 3 * 1024 ** 3].map(formatSize)).toEqual(["0 B", "999 B", "1.0 KB", "1.5 KB", "10 KB", "5.0 MB", "3.0 GB"]);
  });
  test("octal and rwx flags round-trip", () => {
    expect(flagsOf("644")).toEqual([true, true, false, true, false, false, true, false, false]);
    expect(octalOf(flagsOf("755")!)).toBe("755");
    expect(flagsOf("888")).toBeNull();
    expect(flagsOf("64")).toBeNull();
  });
});

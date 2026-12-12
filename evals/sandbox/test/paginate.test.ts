import { expect, test } from "bun:test";
import { pageCount, paginate } from "../src/paginate.ts";

const items = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

test("pageCount rounds up and never drops below one", () => {
  expect(pageCount(20, 10)).toBe(2);
  expect(pageCount(0, 10)).toBe(1);
});

test("paginate returns the requested page", () => {
  const p = paginate(items(20), 2, 10);
  expect(p.items[0]).toBe(11);
  expect(p.pages).toBe(2);
});

test("paginate clamps a page past the end", () => {
  expect(paginate(items(20), 9, 10).page).toBe(2);
});

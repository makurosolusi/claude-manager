import { expect, test } from "bun:test";
import { placeTooltip } from "../src/web/lib/tooltip.place.ts";

const vp = { width: 390, height: 800 };
const box = (left: number, width: number, top = 300, height = 40) => ({ left, right: left + width, top, bottom: top + height });

test("a bubble inside the viewport is left alone", () => {
  expect(placeTooltip(box(50, 256), vp, "top")).toEqual({ dx: 0, flip: false });
});

test("a bubble cut off on the left (measured -149 px at 390 px) moves to 16 px from the edge", () => {
  const { dx } = placeTooltip(box(-149, 256), vp, "top");
  expect(-149 + dx).toBe(16);
});

test("a bubble running past the right edge moves back 16 px inside", () => {
  const { dx } = placeTooltip(box(200, 256), vp, "bottom");
  expect(200 + 256 + dx).toBe(390 - 16);
});

test("a bubble wider than the room keeps its start readable", () => {
  const { dx } = placeTooltip(box(0, 380), vp, "top");
  expect(0 + dx).toBe(16);
});

test("flips when it would leave the viewport vertically, and only then", () => {
  expect(placeTooltip(box(50, 200, 4), vp, "top").flip).toBe(true);
  expect(placeTooltip(box(50, 200, 100), vp, "top").flip).toBe(false);
  expect(placeTooltip(box(50, 200, 770), vp, "bottom").flip).toBe(true);
  expect(placeTooltip(box(50, 200, 300), vp, "bottom").flip).toBe(false);
  expect(placeTooltip(box(50, 200, 4), vp, "right").flip).toBe(false);
});

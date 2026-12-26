import { expect, test } from "bun:test";
import { placeTooltip, placeWhenStill } from "../src/web/lib/tooltip.place.ts";

/** An animation of a layer that holds the trigger, ended by `end`. */
function growing(trigger: unknown, endTime = 200) {
  let end = () => {};
  const finished = new Promise<void>((done) => { end = done; });
  return { a: { playState: "running", finished, effect: { getComputedTiming: () => ({ endTime }), target: { contains: (n: unknown) => n === trigger } } } as unknown as Animation, end };
}
const onScreen = (on = true) => ({ isConnected: on, getClientRects: () => (on ? [1] : []) }) as unknown as Element & { isConnected: boolean };

test("a tooltip is placed only when the layer around its trigger has stopped moving, and not at all once the trigger left", async () => {
  const did: string[] = [];
  const place = (trigger: Element, ...animations: Animation[]) => placeWhenStill(trigger, animations, () => did.push("placed"), () => did.push("gone"));
  const trigger = onScreen();
  const layer = growing(trigger);
  place(trigger, layer.a);
  expect(did).toEqual([]);
  layer.end();
  await Bun.sleep(0);
  expect(did).toEqual(["placed"]);
  const leaving = onScreen();
  const closing = growing(leaving);
  place(leaving, closing.a);
  (leaving as { isConnected: boolean }).isConnected = false;
  closing.end();
  await Bun.sleep(0);
  expect(did).toEqual(["placed", "gone"]);
  place(trigger, growing(trigger, Infinity).a, growing(onScreen()).a); // a spinner, and somebody else's movement
  expect(did).toEqual(["placed", "gone", "placed"]);
});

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

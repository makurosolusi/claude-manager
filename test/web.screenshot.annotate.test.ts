import { describe, expect, test } from "bun:test";
import { arrowHead, cropOf, emptyHistory, fitSize, pushShape, redo, rectBetween, shapeFromDrag, shrinkFactor, undo, type Shape } from "../src/web/lib/screenshot.annotate.ts";
import { blockFor, pixelate } from "../src/web/lib/screenshot.pixelate.ts";

const B = { w: 100, h: 80 };

describe("screenshot geometry", () => {
  test("rectBetween orders corners and clamps to the image", () => {
    expect(rectBetween({ x: 50, y: 70 }, { x: -10, y: 20 }, B)).toEqual({ x: 0, y: 20, w: 50, h: 50 });
    expect(rectBetween({ x: 90, y: 10 }, { x: 200, y: 500 }, B)).toEqual({ x: 90, y: 10, w: 10, h: 70 });
  });
  test("tiny drags make no shape", () => {
    expect(shapeFromDrag("box", "#f00", { x: 5, y: 5 }, { x: 7, y: 40 }, B)).toBeNull();
    expect(shapeFromDrag("arrow", "#f00", { x: 5, y: 5 }, { x: 6, y: 6 }, B)).toBeNull();
    expect(shapeFromDrag("blur", "#f00", { x: 5, y: 5 }, { x: 40, y: 40 }, B)).toEqual({ kind: "blur", rect: { x: 5, y: 5, w: 35, h: 35 } });
  });
  test("arrow head barbs sit behind the tip, symmetric", () => {
    const [a, b] = arrowHead({ x: 0, y: 0 }, { x: 10, y: 0 }, 5);
    expect(a.x).toBeLessThan(10);
    expect(b.x).toBeCloseTo(a.x);
    expect(a.y).toBeCloseTo(-b.y);
  });
  test("fitSize downscales the long side and never upscales", () => {
    expect(fitSize(8000, 4000)).toEqual({ w: 4096, h: 2048 });
    expect(fitSize(800, 600)).toEqual({ w: 800, h: 600 });
  });
  test("shrinkFactor is 1 under the limit and shrinks area enough over it", () => {
    expect(shrinkFactor(100, 200)).toBe(1);
    const k = shrinkFactor(400, 100);
    expect(k).toBeLessThan(0.5);
    expect(k * k * 400).toBeLessThan(100);
  });
  test("cropOf takes the last crop", () => {
    const s: Shape[] = [{ kind: "crop", rect: { x: 0, y: 0, w: 5, h: 5 } }, { kind: "box", color: "#f00", rect: { x: 0, y: 0, w: 1, h: 1 } }, { kind: "crop", rect: { x: 1, y: 1, w: 9, h: 9 } }];
    expect(cropOf(s)).toEqual({ x: 1, y: 1, w: 9, h: 9 });
    expect(cropOf([])).toBeNull();
  });
});

describe("screenshot undo stack", () => {
  const s = (n: number): Shape => ({ kind: "text", color: "#000", at: { x: n, y: n }, text: String(n) });
  test("undo and redo walk the shapes; a new shape drops the redo branch", () => {
    let h = pushShape(pushShape(emptyHistory(), s(1)), s(2));
    expect(h.now).toHaveLength(2);
    h = undo(h);
    expect(h.now).toEqual([s(1)]);
    h = redo(h);
    expect(h.now).toHaveLength(2);
    h = undo(undo(h));
    expect(h.now).toEqual([]);
    expect(undo(h)).toBe(h);
    h = pushShape(h, s(3));
    expect(h.future).toEqual([]);
    expect(redo(h)).toBe(h);
  });
});

describe("pixelate", () => {
  test("averages blocks inside the region and leaves the rest", () => {
    const w = 8, h = 8, data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([i % 2 ? 0 : 200, 0, 0, 255], i * 4);
    pixelate({ data, width: w, height: h }, { x: 0, y: 0, w: 4, h: 4 }, 4);
    expect(data[0]).toBe(100);
    expect(data[(3 * w + 3) * 4]).toBe(100);
    expect(data[4 * 4]).toBe(200); // x=4,y=0 untouched
    expect(blockFor({ x: 0, y: 0, w: 20, h: 20 })).toBe(8);
  });
});

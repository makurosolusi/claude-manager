import { describe, expect, test } from "bun:test";
import { pinch, readZoom, settle, wheelFactor, ZOOM, zoomAbout } from "../src/web/lib/lightbox.zoom.ts";

const box = { w: 1000, h: 800 };
const tall = { w: 160, h: 800 };
const FIT = { zoom: 1, x: 0, y: 0 };

describe("viewer zoom", () => {
  test("zooms toward the pointer and keeps the picture's edges at the screen's", () => {
    expect(zoomAbout(FIT, 2, 100, 50, box, box)).toEqual({ zoom: 2, x: -100, y: -50 });
    expect(zoomAbout(FIT, 99, 0, 0, box, box).zoom).toBe(ZOOM.max);
    expect(settle({ zoom: 2, x: 9999, y: -9999 }, box, box)).toEqual({ zoom: 2, x: 500, y: -400 });
    // Narrower than the screen: stays in the middle sideways.
    expect(settle({ zoom: 2, x: 300, y: 100 }, tall, box)).toEqual({ zoom: 2, x: 0, y: 100 });
    expect(zoomAbout({ zoom: 3, x: 50, y: 50 }, 1, 0, 0, box, box)).toEqual(FIT);
  });

  test("one step on a tall picture is its full width, never past 1:1 or the limit", () => {
    expect(readZoom({ w: 600, h: 3000 }, tall, box)).toBe(3.75);
    expect(readZoom({ w: 2000, h: 10000 }, tall, box)).toBe(6.25);
    expect(readZoom({ w: 600, h: 30000 }, { w: 16, h: 800 }, box)).toBe(ZOOM.max);
    expect(readZoom({ w: 300, h: 200 }, { w: 300, h: 200 }, box)).toBe(1);
  });

  test("a mouse notch is one step; a trackpad turns smoothly", () => {
    expect(wheelFactor(-100, false)).toBeCloseTo(ZOOM.step);
    expect(wheelFactor(400, false)).toBeCloseTo(1 / ZOOM.step);
    expect(wheelFactor(-10, false)).toBeLessThan(1.1);
    expect(wheelFactor(-10, true)).toBeCloseTo(Math.exp(0.1));
  });

  test("two fingers zoom about their middle and move with it; one finger only moves", () => {
    const c = { x: 500, y: 400 };
    expect(pinch(FIT, [{ x: 400, y: 400 }, { x: 600, y: 400 }], [{ x: 300, y: 400 }, { x: 700, y: 400 }], c, box, box)).toEqual({ zoom: 2, x: 0, y: 0 });
    expect(pinch({ zoom: 2, x: 0, y: 0 }, [{ x: 10, y: 10 }], [{ x: 60, y: 30 }], c, box, box)).toEqual({ zoom: 2, x: 50, y: 20 });
    expect(pinch(FIT, [{ x: 10, y: 10 }], [{ x: 60, y: 30 }], c, box, box)).toEqual(FIT);
  });
});

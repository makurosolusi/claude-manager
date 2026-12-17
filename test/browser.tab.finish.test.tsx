import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { StepRow } from "../src/server/browser.steps.ts";
import { PinnedStep } from "../src/web/components/browser.pin.tsx";
import { BrowserSteps } from "../src/web/components/browser.steps.tsx";
import { FLAT_MS, FLAT_SPREAD, FlatWatch, isFlat } from "../src/web/lib/browser.flat.ts";
import { chromeTone } from "../src/web/lib/browser.tone.ts";
import { FIT, PinchGesture, ZOOM_MAX, panBy, transformOf, zoomAt, type ZoomBox } from "../src/web/lib/use.pinch.zoom.ts";

// test-only fixtures
const box: ZoomBox = { w: 400, h: 300, cx: 200, cy: 150 };
const row = (n: number, extra: Partial<StepRow> = {}): StepRow => ({ n, ts: 1000 + n, session: "s1", agent: "coder", profile: "p", target: "a.test/", verb: "click", decision: "allow", result: "ok", ...extra });

describe("pinch zoom", () => {
  test("zooming keeps the point under the fingers where it was", () => {
    const v = zoomAt(FIT, 2, 100, 50, box);
    // the content point at (100, 50) from the centre sat at 100 before; x + scale * 100 must be 100 after
    expect(v).toEqual({ scale: 2, x: -100, y: -50 });
    expect(v.x + v.scale * 100).toBe(100);
  });

  test("the scale stops at ZOOM_MAX and at 1, and a fit picture is centred", () => {
    expect(zoomAt(FIT, 100, 0, 0, box).scale).toBe(ZOOM_MAX);
    expect(zoomAt(zoomAt(FIT, 2, 0, 0, box), 0.01, 0, 0, box)).toEqual(FIT);
  });

  test("a picture never leaves the box: the shift is capped by the scale", () => {
    const v = panBy(zoomAt(FIT, 2, 0, 0, box), 9999, -9999, box);
    expect(v).toEqual({ scale: 2, x: 200, y: -150 });
    expect(panBy(FIT, 50, 50, box)).toEqual(FIT);
  });

  test("the transform is empty when fit", () => {
    expect(transformOf(FIT)).toBe("");
    expect(transformOf({ scale: 2, x: 5, y: -3 })).toBe("translate(5px, -3px) scale(2)");
  });

  test("two fingers moving apart zoom in, one finger then pans, a double tap fits", () => {
    const g = new PinchGesture();
    g.press(1, 150, 150, 0);
    g.press(2, 250, 150, 10);
    g.move(2, 350, 150, box); // spread 100 -> 200: x2
    expect(g.view.scale).toBe(2);
    g.release(2);
    const before = g.view.x;
    g.move(1, 160, 150, box); // one finger: 10 px to the right
    expect(g.view.x).toBe(before + 10);
    g.release(1);
    g.press(3, 100, 100, 1000);
    g.release(3);
    g.press(3, 105, 102, 1200); // within 300 ms and 30 px
    expect(g.view).toEqual(FIT);
  });

  test("one finger on a fit picture does nothing; two taps far apart in time do not fit", () => {
    const g = new PinchGesture();
    g.press(1, 10, 10, 0);
    g.move(1, 90, 90, box);
    expect(g.view).toEqual(FIT);
    g.release(1);
    g.wheel(-100, 200, 150, box);
    expect(g.view.scale).toBeGreaterThan(1);
    g.press(2, 5, 5, 1000);
    g.release(2);
    g.press(2, 5, 5, 5000);
    expect(g.view.scale).toBeGreaterThan(1);
  });
});

describe("blank page (flat picture)", () => {
  const px = (rgb: [number, number, number], n = 4) => Array.from({ length: n }, () => [...rgb, 255]).flat();

  test("a picture of one colour is flat, noise within the spread too, a real picture is not", () => {
    expect(isFlat(px([255, 255, 255]))).toBe(true);
    expect(isFlat([...px([255, 255, 255], 3), 255 - FLAT_SPREAD, 255, 255, 255])).toBe(true);
    expect(isFlat([...px([255, 255, 255], 3), 255 - FLAT_SPREAD - 1, 255, 255, 255])).toBe(false);
    expect(isFlat([])).toBe(false);
  });

  test("blank only after the picture was flat for FLAT_MS, and any change starts over", () => {
    const w = new FlatWatch();
    w.look(true, 0);
    expect(w.blank(FLAT_MS - 1)).toBe(false);
    w.look(true, 2000); // still the same flat run
    expect(w.blank(FLAT_MS)).toBe(true);
    w.look(false, FLAT_MS + 1);
    expect(w.blank(FLAT_MS + 2)).toBe(false);
    w.look(true, 10_000);
    expect(w.blank(10_000 + FLAT_MS - 1)).toBe(false);
  });
});

describe("pinned step", () => {
  test("a step's verb is a toggle that pins it; the pinned one is marked", () => {
    const html = renderToStaticMarkup(<BrowserSteps rows={[row(0), row(1, { verb: "type" })]} onPin={() => {}} pinned={1} />);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("Show the page at this step");
    expect(html).not.toMatch(/disabled=""/);
  });

  test("without onPin a step with no picture stays a disabled label", () => {
    expect(renderToStaticMarkup(<BrowserSteps rows={[row(0)]} />)).toMatch(/disabled=""/);
  });

  test("the pinned view shows the step's details and a Back to live button", () => {
    const html = renderToStaticMarkup(<PinnedStep row={row(3, { thumb: "a.jpg", ms: 420, net: 1 })} onLive={() => {}} />);
    expect(html).toContain('aria-label="Pinned step"');
    expect(html).toContain("click");
    expect(html).toContain("a.test/");
    expect(html).toContain("420 ms · 1 failed request");
    expect(html).toContain("Back to live");
  });

  test("a step with no picture says so, a refused one says why", () => {
    const html = renderToStaticMarkup(<PinnedStep row={row(4, { result: "denied", reason: "paused" })} onLive={() => {}} />);
    expect(html).toContain("This step took no picture.");
    expect(html).toContain("refused · paused");
  });
});

describe("strip colours", () => {
  test("theme tokens by default, white only on the black stage", () => {
    expect(chromeTone().ghost).toContain("text-foreground");
    expect(chromeTone(false).edge).toBe("border-border");
    expect(chromeTone(true).ghost).toContain("text-white");
    expect(chromeTone(true).edge).toBe("border-white/20");
  });
});

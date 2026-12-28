import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ScreenshotEditor, START } from "../src/web/components/screenshot.editor.tsx";
import { commit, cropOf, emptyHistory, redo, replaceAt, undo, type Shape } from "../src/web/lib/screenshot.annotate.ts";
import { fitRatio, hitHandle, hitTest, moveShape, pixelRect, resizeRect } from "../src/web/lib/screenshot.geometry.ts";
import { dragShapes, press, selectedIndex, type Drag } from "../src/web/lib/screenshot.gesture.ts";
import { paint, type Source } from "../src/web/lib/screenshot.render.ts";

const B = { w: 200, h: 100 };
const text = () => ({ w: 40, h: 12 });
const crop = (x: number, y: number, w: number, h: number): Shape => ({ kind: "crop", rect: { x, y, w, h } });
const box = (x: number, y: number, w: number, h: number): Shape => ({ kind: "box", color: "#f00", rect: { x, y, w, h } });
const env = { bounds: B, ratio: null };

/** Press at `from`, move through every point, and return the history after the release. */
function gesture(shapes: Shape[], tool: "crop" | "select" | "blur", sel: number | "crop" | null, ...pts: [number, number][]) {
  const [first, ...rest] = pts.map(([x, y]) => ({ x, y }));
  const start = press({ shapes, tool, sel, color: "#f00", p: first!, radius: 6, textSize: text });
  let preview = shapes;
  for (const p of rest) preview = dragShapes({ ...start.drag!, id: 1, to: p, moved: true } as Drag, env);
  return { start, h: commit({ ...emptyHistory(), now: shapes }, preview) };
}

describe("opening the editor", () => {
  test("Crop is the chosen tool, as if the owner had clicked it", () => {
    expect(START).toEqual({ tool: "crop", sel: "crop" });
    const html = renderToStaticMarkup(createElement(ScreenshotEditor, { source: { width: 200, height: 100 } as Source, onCancel: () => {}, onSend: () => {} }));
    expect(html).toContain('aria-label="Crop" title="Crop" aria-pressed="true"');
    expect(html).toContain("Drag on the picture to crop.");
  });
  test("nothing is picked until the first drag, which draws a crop that stays picked", () => {
    // Nothing picked: one Escape closes the editor, and Send exports the whole picture.
    expect(selectedIndex([], START.sel)).toBeNull();
    const { h } = gesture([], START.tool, START.sel, [10, 10], [60, 50]);
    expect(h.now).toEqual([crop(10, 10, 50, 40)]);
    expect(selectedIndex(h.now, START.sel)).toBe(0);
  });
});

describe("move", () => {
  test("a crop moves and stays inside the image", () => {
    expect(gesture([crop(10, 10, 50, 40)], "crop", "crop", [30, 30], [40, 35]).h.now).toEqual([crop(20, 15, 50, 40)]);
    expect(gesture([crop(10, 10, 50, 40)], "crop", "crop", [30, 30], [999, -999]).h.now).toEqual([crop(150, 0, 50, 40)]);
  });
  test("arrow, pen and text move as one piece", () => {
    expect(moveShape({ kind: "arrow", color: "#000", from: { x: 1, y: 2 }, to: { x: 11, y: 12 } }, 5, 5, B, text)).toMatchObject({ from: { x: 6, y: 7 }, to: { x: 16, y: 17 } });
    expect(moveShape({ kind: "pen", color: "#000", points: [{ x: 1, y: 1 }, { x: 3, y: 3 }] }, -50, 0, B, text)).toMatchObject({ points: [{ x: 0, y: 1 }, { x: 2, y: 3 }] });
    expect(moveShape({ kind: "text", color: "#000", at: { x: 10, y: 10 }, text: "a" }, 500, 0, B, text)).toMatchObject({ at: { x: 160, y: 10 } });
  });
});

describe("resize", () => {
  const r = { x: 50, y: 20, w: 60, h: 40 };
  test("corner and side handles, flipping past the opposite side, clamped with a minimum", () => {
    expect(resizeRect(r, "se", { x: 130, y: 80 }, B)).toEqual({ x: 50, y: 20, w: 80, h: 60 });
    expect(resizeRect(r, "w", { x: 70, y: 99 }, B)).toEqual({ x: 70, y: 20, w: 40, h: 40 });
    expect(resizeRect(r, "e", { x: 20, y: 0 }, B)).toEqual({ x: 20, y: 20, w: 30, h: 40 });
    expect(resizeRect(r, "se", { x: 999, y: 999 }, B)).toEqual({ x: 50, y: 20, w: 150, h: 80 });
    expect(resizeRect(r, "e", { x: 50, y: 0 }, B, { min: 16 })).toEqual({ x: 50, y: 20, w: 16, h: 40 });
  });
  test("a ratio holds on corners and sides without leaving the image", () => {
    expect(resizeRect(r, "se", { x: 999, y: 999 }, B, { ratio: 1 })).toEqual({ x: 50, y: 20, w: 80, h: 80 });
    expect(resizeRect(r, "nw", { x: 100, y: 0 }, B, { ratio: 2 })).toEqual({ x: 0, y: 5, w: 110, h: 55 });
    const side = resizeRect(r, "e", { x: 130, y: 0 }, B, { ratio: 1 });
    expect(side).toEqual({ x: 50, y: 0, w: 80, h: 80 });
    expect(fitRatio({ x: 0, y: 0, w: 160, h: 90 }, 1, B)).toEqual({ x: 35, y: 0, w: 90, h: 90 });
  });
  test("an arrow end moves alone", () => {
    const a: Shape = { kind: "arrow", color: "#000", from: { x: 10, y: 10 }, to: { x: 90, y: 90 } };
    expect(gesture([a], "select", 0, [90, 90], [120, 40]).h.now).toEqual([{ ...a, to: { x: 120, y: 40 } }]);
  });
});

describe("single crop", () => {
  test("a drag outside the frame replaces the crop", () => {
    const { h } = gesture([crop(10, 10, 40, 40), box(1, 1, 5, 5)], "crop", "crop", [100, 20], [180, 90]);
    expect(h.now).toEqual([box(1, 1, 5, 5), crop(100, 20, 80, 70)]);
    expect(cropOf(undo(h).now)).toEqual({ x: 10, y: 10, w: 40, h: 40 });
  });
});

describe("one undo step per drag", () => {
  test("many pointer moves are one step; undo and redo walk it", () => {
    const start = [crop(10, 10, 50, 40)];
    const { h } = gesture(start, "crop", "crop", [30, 30], [31, 30], [35, 33], [50, 40]);
    expect(h.past).toEqual([start]);
    expect(undo(h).now).toEqual(start);
    expect(redo(undo(h)).now).toEqual(h.now);
  });
  test("a click without movement adds no step", () => {
    const start = [box(10, 10, 50, 40)];
    expect(gesture(start, "select", null, [10, 30]).h.past).toEqual([]);
    expect(gesture(start, "select", 0, [10, 30], [10, 30]).h.past).toEqual([]);
  });
  test("remove and recolour are undoable; repeated keys merge into one step", () => {
    const start = { ...emptyHistory(), now: [box(1, 1, 9, 9)] };
    expect(undo(commit(start, replaceAt(start.now, 0, null))).now).toEqual(start.now);
    const once = commit(start, [box(2, 1, 9, 9)]);
    const held = commit(once, [box(3, 1, 9, 9)], true);
    expect(held.past).toHaveLength(1);
    expect(commit(held, [box(3, 1, 9, 9)])).toBe(held);
  });
});

describe("select", () => {
  test("the top mark wins, a box edge or line beats a box interior, empty space deselects", () => {
    const line: Shape = { kind: "arrow", color: "#000", from: { x: 20, y: 50 }, to: { x: 80, y: 50 } };
    const shapes: Shape[] = [line, box(10, 10, 100, 80), crop(0, 0, 200, 100)];
    expect(hitTest(shapes, { x: 50, y: 52 }, 6, text)).toBe(0);
    expect(hitTest(shapes, { x: 50, y: 30 }, 6, text)).toBe(1);
    expect(hitTest([box(0, 0, 50, 50), box(0, 0, 50, 50)], { x: 0, y: 25 }, 6, text)).toBe(1);
    expect(hitTest(shapes, { x: 190, y: 95 }, 6, text)).toBeNull();
    expect(press({ shapes, tool: "select", sel: 1, color: "#f00", p: { x: 190, y: 95 }, radius: 6, textSize: text })).toEqual({ sel: null, drag: null });
  });
  test("handles answer within the radius; the middle of a small crop still moves it", () => {
    expect(hitHandle(crop(20, 20, 100, 60), { x: 12, y: 12 }, 12)).toBe("nw");
    expect(hitHandle(crop(20, 20, 20, 20), { x: 30, y: 30 }, 22)).toBeNull();
    expect(hitHandle(box(20, 20, 100, 60), { x: 70, y: 50 }, 12)).toBeNull();
  });
});

describe("mark sizes", () => {
  /** What `paint` asks of the canvas on a 900 px wide picture (stroke 3, text 18), with the pen it holds then. */
  function painted(shapes: Shape[]) {
    const ops: unknown[][] = [];
    const ctx = new Proxy({ canvas: { width: 900, height: 600 } } as Record<string, unknown>, {
      get: (o, k: string) => o[k] ?? ((...args: unknown[]) => { if (k !== "drawImage") ops.push([k, o.lineWidth, o.font, o.fillStyle, ...args]); }),
      set: (o, k: string, v) => { o[k] = v; return true; },
    });
    paint(ctx as unknown as CanvasRenderingContext2D, { width: 900, height: 600 } as Source, shapes);
    return ops;
  }
  const arrow = (size?: "s" | "m" | "l"): Shape => ({ kind: "arrow", color: "#f00", size, from: { x: 0, y: 100 }, to: { x: 200, y: 100 } });
  const marks = (size?: "s"): Shape[] => [arrow(size), { kind: "box", color: "#f00", size, rect: { x: 1, y: 1, w: 9, h: 9 } }, { kind: "text", color: "#f00", size, at: { x: 1, y: 1 }, text: "a" }, { kind: "number", color: "#f00", size, at: { x: 50, y: 50 }, n: 1 }];

  test("a large arrow has a shaft and a head 2.8 times those of a small one", () => {
    const reach = (size: "s" | "l") => {
      const ops = painted([arrow(size)]);
      const barb = ops.filter((o) => o[0] === "moveTo")[1]!; // the head starts at its first barb
      return { width: ops.find((o) => o[0] === "stroke")![1] as number, head: Math.hypot(200 - (barb[4] as number), 100 - (barb[5] as number)) };
    };
    expect(reach("l").width).toBeCloseTo(reach("s").width * 2.8);
    expect(reach("l").head).toBeCloseTo(reach("s").head * 2.8);
  });
  test("marks without a size are drawn as before, which is small", () => {
    expect(painted(marks())).toEqual(painted(marks("s")));
    expect(painted(marks()).find((o) => o[0] === "strokeRect")![1]).toBe(3);
    expect(painted(marks()).find((o) => o[0] === "fillText")![2]).toBe("600 18px system-ui, sans-serif");
  });
  test("the number on a white dot is dark, on any other white", () => {
    const ink = (color: string) => painted([{ kind: "number", color, at: { x: 50, y: 50 }, n: 7 }]).find((o) => o[0] === "fillText")![3];
    expect(ink("#ffffff")).toBe("#111827");
    expect(ink("#111827")).toBe("#ffffff");
  });
  test("a large text is picked and kept inside the picture by its own size", () => {
    const sized = (_: string, size?: "s" | "m" | "l") => ({ w: size === "l" ? 100 : 40, h: 12 });
    const large: Shape = { kind: "text", color: "#000", size: "l", at: { x: 10, y: 10 }, text: "a" };
    expect(hitTest([large], { x: 90, y: 15 }, 1, sized)).toBe(0);
    expect(moveShape(large, 500, 0, B, sized)).toMatchObject({ at: { x: 100, y: 10 } });
  });
});

describe("blur after move", () => {
  /** A canvas context over a real pixel buffer; like the browser, get/putImageData truncate to whole pixels. */
  function fakeCtx(w: number, h: number) {
    const data = new Uint8ClampedArray(w * h * 4);
    const secret = (x: number, y: number) => ((x + y) % 2 ? 255 : 0);
    const ctx = {
      canvas: { width: w, height: h },
      drawImage: () => { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([secret(x, y), 0, 0, 255], (y * w + x) * 4); },
      getImageData: (x: number, y: number, rw: number, rh: number) => {
        const x0 = Math.trunc(x), y0 = Math.trunc(y), width = Math.trunc(rw), height = Math.trunc(rh);
        const out = new Uint8ClampedArray(width * height * 4);
        for (let j = 0; j < height; j++) out.set(data.subarray(((y0 + j) * w + x0) * 4, ((y0 + j) * w + x0 + width) * 4), j * width * 4);
        return { data: out, width, height };
      },
      putImageData: (img: { data: Uint8ClampedArray; width: number; height: number }, x: number, y: number) => {
        for (let j = 0; j < img.height; j++) data.set(img.data.subarray(j * img.width * 4, (j + 1) * img.width * 4), ((Math.trunc(y) + j) * w + Math.trunc(x)) * 4);
      },
    };
    const readable = (x: number, y: number) => data[(y * w + x) * 4] === secret(x, y);
    return { ctx: ctx as unknown as CanvasRenderingContext2D, readable };
  }
  const leaks = (shape: Shape) => {
    const { ctx, readable } = fakeCtx(64, 48);
    paint(ctx, { width: 64, height: 48 } as never, [shape]);
    const r = pixelRect((shape as { rect: { x: number; y: number; w: number; h: number } }).rect, { w: 64, h: 48 });
    let n = 0;
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) if (readable(x, y)) n++;
    return { n, r, readable };
  };
  test("a fractional rect hides every pixel it touches", () => {
    const { n, r } = leaks({ kind: "blur", rect: { x: 10.7, y: 5.6, w: 20.7, h: 16.6 } });
    expect(r).toEqual({ x: 10, y: 5, w: 22, h: 18 });
    expect(n).toBe(0);
  });
  test("a moved blur hides exactly the new place, also against the edge", () => {
    const moved = gesture([{ kind: "blur", rect: { x: 4, y: 4, w: 16, h: 16 } }], "select", 0, [10, 10], [999, 999]).h.now[0]!;
    expect(moved).toEqual({ kind: "blur", rect: { x: 184, y: 84, w: 16, h: 16 } });
    const { n, readable } = leaks({ kind: "blur", rect: { x: 48, y: 32, w: 16, h: 16 } });
    expect(n).toBe(0);
    expect(readable(4, 4)).toBe(true);
  });
});

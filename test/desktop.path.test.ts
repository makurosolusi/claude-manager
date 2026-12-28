import { describe, expect, test } from "bun:test";
import { pathToStrokes, POINTS_MAX, STROKES_MAX, svgToPath } from "../src/desktop/desktop.path.ts";

type Pt = [number, number];
type Curve = (t: number) => Pt;

const PLAIN = { box: null, margin: 0.04, flat: 0.1, gap: 4 };

function draw(path: string, fit: Partial<Parameters<typeof pathToStrokes>[1]> = {}) {
  const result = pathToStrokes(path, { ...PLAIN, ...fit });
  if (!result.ok) throw new Error(result.error);
  return result;
}

const errorOf = (path: string, fit: Partial<Parameters<typeof pathToStrokes>[1]> = {}) => {
  const result = pathToStrokes(path, { ...PLAIN, ...fit });
  return result.ok ? null : result.error;
};

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const once = (points: Pt[]) => points.filter((p, i) => i === 0 || dist(p, points[i - 1]!) > 0);
const steps = (points: Pt[]) => once(points).slice(1).map((p, i) => dist(p, once(points)[i]!));
const times = (points: Pt[], at: Pt) => points.filter((p) => dist(p, at) < 1e-9).length;

// The curves by their own formulas, not the module's.
const cubic = (a: Pt, b: Pt, c: Pt, d: Pt): Curve => (t) => {
  const u = 1 - t;
  return [0, 1].map((i) => u ** 3 * a[i]! + 3 * u * u * t * b[i]! + 3 * u * t * t * c[i]! + t ** 3 * d[i]!) as Pt;
};

function offCurve(p: Pt, curves: Curve[]): number {
  let best = Infinity;
  for (const curve of curves) {
    const n = 400;
    let near = 0, d = Infinity;
    for (let i = 0; i <= n; i++) {
      const here = dist(p, curve(i / n));
      if (here < d) [d, near] = [here, i / n];
    }
    let low = Math.max(0, near - 1 / n), high = Math.min(1, near + 1 / n);
    for (let i = 0; i < 80; i++) {
      const a = low + (high - low) / 3, b = high - (high - low) / 3;
      if (dist(p, curve(a)) < dist(p, curve(b))) high = b;
      else low = a;
    }
    best = Math.min(best, d, dist(p, curve((low + high) / 2)));
  }
  return best;
}

/** Furthest the curves lie from the line through every third point. A corner is sent three times, so no line skips it. */
function missed(points: Pt[], curves: Curve[]): number {
  const runs: Pt[][] = [[]];
  points.forEach((p, i) => {
    const run = runs.at(-1)!;
    if (i && dist(p, points[i - 1]!) === 0) {
      if (run.length > 1) runs.push([p]);
    } else run.push(p);
  });
  const lines: Curve[] = runs.flatMap((run) => {
    const thirds = run.filter((_, i) => i % 3 === 0 || i === run.length - 1);
    return thirds.slice(1).map((b, i): Curve => (t) => [thirds[i]![0] + (b[0] - thirds[i]![0]) * t, thirds[i]![1] + (b[1] - thirds[i]![1]) * t]);
  });
  let worst = 0;
  for (const curve of curves) for (let i = 0; i <= 500; i++) worst = Math.max(worst, offCurve(curve(i / 500), lines));
  return worst;
}

const circle = (r: number) => `M${r} 0A${r} ${r} 0 0 1 ${-r} 0A${r} ${r} 0 0 1 ${r} 0Z`;
const round = (r: number): Curve => (t) => [r * Math.cos(2 * Math.PI * t), r * Math.sin(2 * Math.PI * t)];

describe("pathToStrokes", () => {
  test("case 1: a line has its ends three times and even steps", () => {
    const [line, ...rest] = draw("M0 0 L100 0").strokes;
    expect(rest).toEqual([]);
    expect([times(line!, [0, 0]), times(line!, [100, 0])]).toEqual([3, 3]);
    expect(line!.every(([x, y]) => y === 0 && x >= 0 && x <= 100)).toBe(true);
    expect(Math.max(...steps(line!))).toBeLessThanOrEqual(12 + 1e-9);
  });

  test("a straight line takes three gaps in one step", () => {
    const [long] = draw("M0 0L120 0").strokes;
    expect(long).toHaveLength(15);
    expect(steps(long!)).toEqual(Array(10).fill(12));
    expect(draw("M0 0L10 0").strokes).toEqual([[[0, 0], [0, 0], [0, 0], [10, 0], [10, 0], [10, 0]]]);
  });

  test("corners and the closing line of straight shapes", () => {
    const [bent] = draw("M0 0L100 0L100 100").strokes;
    expect(times(bent!, [100, 0])).toBe(3);
    expect([bent![0], bent!.at(-1)]).toEqual([[0, 0], [100, 100]]);
    expect(Math.max(...steps(bent!))).toBeLessThanOrEqual(12 + 1e-9);
    const [closed] = draw("M0 0H100V100Z").strokes;
    expect(closed!.at(-1)).toEqual([0, 0]);
    expect(Math.max(...steps(closed!))).toBeLessThanOrEqual(12 + 1e-9);
  });

  test("a straight line between curves keeps its end, and curves keep their points", () => {
    expect(draw("M0 0C0 80 100 80 100 0").points).toBe(53);
    expect(draw(circle(50)).points).toBe(93);
    const [mixed] = draw("M0 0C0 20 20 20 20 0L45 0C45 20 65 20 65 0").strokes;
    for (const end of [[20, 0], [45, 0]] as Pt[]) expect(times(mixed!, end)).toBe(3);
  });

  test("case 2: each corner of a closed square stands three times and it ends at its start", () => {
    for (const path of ["M0 0H10V10H0Z", "m0,0 10,0 0,10-10,0 0-10z"]) {
      const [square] = draw(path).strokes;
      for (const corner of [[10, 0], [10, 10], [0, 10]] as Pt[]) expect(times(square!, corner)).toBe(3);
      expect(times(square!, [0, 0])).toBe(6);
      expect(square!.slice(-3)).toEqual([[0, 0], [0, 0], [0, 0]]);
    }
  });

  test("case 3: a circle of radius 50 stays on the circle", () => {
    const [points] = draw(circle(50)).strokes;
    for (const p of points!) expect(Math.abs(Math.hypot(...p) - 50)).toBeLessThan(0.001);
    console.log(`case 3: missed by every third ${missed(points!, [round(50)]).toFixed(4)}`);
    expect(missed(points!, [round(50)])).toBeLessThanOrEqual(0.3);
    expect(Math.max(...steps(points!))).toBeLessThanOrEqual(4);
  });

  test("case 4: a tighter curve gets shorter steps", () => {
    const [points] = draw(circle(5)).strokes;
    expect(Math.max(...steps(points!))).toBeLessThan(1.2);
    expect(steps(points!).filter((s) => s > 1).length).toBeGreaterThan(15);
    console.log(`case 4: missed by every third ${missed(points!, [round(5)]).toFixed(4)}`);
    expect(missed(points!, [round(5)])).toBeLessThanOrEqual(0.3);
  });

  test("case 5: a heart is fitted into a box, centred, in proportion and on the curve", () => {
    const heart = "M50 90C20 70 0 50 0 30C0 0 40 0 50 25C60 0 100 0 100 30C100 50 80 70 50 90Z";
    const source: [Pt, Pt, Pt, Pt][] = [
      [[50, 90], [20, 70], [0, 50], [0, 30]], [[0, 30], [0, 0], [40, 0], [50, 25]],
      [[50, 25], [60, 0], [100, 0], [100, 30]], [[100, 30], [100, 50], [80, 70], [50, 90]],
    ];
    // Own bounds: x 0…100; the top of each lobe, found by sampling, to 90.
    let top = Infinity;
    for (let i = 0; i <= 1_000_000; i++) top = Math.min(top, cubic(...source[1]!)(i / 1_000_000)[1]);
    const scale = Math.min(276 / 100, 276 / (90 - top));
    const map = ([x, y]: Pt): Pt => [250 + (x - 50) * scale, 350 + (y - (top + 90) / 2) * scale];
    const curves = source.map(([a, b, c, d]) => cubic(map(a), map(b), map(c), map(d)));

    const { strokes, points } = draw(heart, { box: [100, 200, 300, 300] });
    const all = strokes[0]!;
    const worst = Math.max(...all.map((p) => offCurve(p, curves)));
    console.log(`case 5: ${points} points, furthest from the curve ${worst.toExponential(2)}, missed by every third ${missed(all, curves).toFixed(3)}`);
    expect(worst).toBeLessThan(0.001);
    expect(missed(all, curves)).toBeLessThanOrEqual(0.3);
    const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
    expect(Math.min(...xs, ...ys)).toBeGreaterThanOrEqual(100);
    expect(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - 250)).toBeLessThan(0.01);
    expect(Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - 350)).toBeLessThan(0.01);
    expect((Math.max(...xs) - Math.min(...xs)) / (Math.max(...ys) - Math.min(...ys))).toBeCloseTo(100 / (90 - top), 3);
    for (const corner of [map([50, 25]), map([50, 90])]) expect(times(all, corner)).toBeGreaterThanOrEqual(3);
  }, 30_000); // the measuring here is heavy: over 5 s on a busy Mac

  test("case 6: a horizontal line lies at mid height over the width less the margins", () => {
    const [line] = draw("M3 7H13", { box: [100, 200, 300, 100] }).strokes;
    expect(line![0]).toEqual([112, 250]);
    expect(line!.at(-1)).toEqual([388, 250]);
    expect(line!.every((p) => p[1] === 250)).toBe(true);
  });

  test("a viewBox is the frame, and a dot goes to the middle of the box", () => {
    expect(draw("M0 0H10", { box: [0, 0, 100, 100], viewBox: [0, 0, 20, 20], margin: 0 }).strokes[0]!.at(-1)).toEqual([50, 0]);
    expect(draw("M7 9h0", { box: [0, 0, 100, 60] }).strokes).toEqual([[[50, 30], [50, 30], [50, 30]]]);
  });

  test.each(["", "   ", "L1 1", "M1", "M0 0 K", "M0,,1", "M0 0L1 1,", "M0 0A1 1 0 2 0 3 3", "Z"])("case 7: %j is an error", (path) => {
    expect(errorOf(path)).toBeString();
  });

  test("case 7: the error names the place", () => {
    expect(errorOf("M0 0 L1 1 K")).toBe('The path is wrong at character 11: "K".');
    expect(errorOf("")).toBe("The path draws nothing.");
    expect(errorOf("M1 1")).toBe("The path draws nothing.");
  });

  test.each(["M NaN 0L1 1", "M0 0L Infinity 1", "M0 0L1e999 0", "M0 0L1e308 0", "M-1e999 0h1"])("case 8: %j is an error", (path) => {
    expect(errorOf(path)).toStartWith("The path is wrong at character");
  });

  test("a frame far smaller than its numbers, and no step length, are errors", () => {
    expect(errorOf("M0 0L1e9 1e9", { box: [0, 0, 100, 100], viewBox: [0, 0, 1e-320, 1e-320] })).toBeString();
    expect(errorOf("M0 0L9 9", { gap: 0 })).toBeString();
  });

  test("case 9: more strokes than fit", () => {
    expect(errorOf("M0 0h1".repeat(STROKES_MAX + 1))).toBe("This drawing has 401 lines; at most 400 fit in one step.");
    expect(draw("M0 0h1".repeat(STROKES_MAX)).strokes).toHaveLength(400);
  });

  test("case 10: too many points are counted, not built", () => {
    const began = performance.now();
    expect(errorOf("M0 0L10000000 0")).toBe("This drawing needs 833,334 points; at most 20,000 fit in one step. Draw it smaller or in parts.");
    expect(errorOf(circle(1e8))).toContain("points; at most 20,000");
    expect(performance.now() - began).toBeLessThan(50);
    // n steps of 12 make n + 5 points: at the limit they go through, five more are counted the same.
    expect(draw(`M0 0H${12 * (POINTS_MAX - 5)}`).points).toBe(POINTS_MAX);
    expect(errorOf(`M0 0H${12 * POINTS_MAX}`)).toContain("needs 20,005 points");
  });

  test("case 13: S and T without a curve before them start at the current point", () => {
    expect(draw("M0 0S50 50 100 0")).toEqual(draw("M0 0C0 0 50 50 100 0"));
    expect(draw("M0 0T100 50")).toEqual(draw("M0 0Q0 0 100 50"));
    expect(draw("M0 0L10 0S50 50 100 0")).toEqual(draw("M0 0L10 0C10 0 50 50 100 0"));
  });

  test("S and T after a curve mirror its control point", () => {
    expect(draw("M0 0C0 20 20 20 20 0S40-20 40 0")).toEqual(draw("M0 0C0 20 20 20 20 0C20-20 40-20 40 0"));
    expect(draw("M0 0q10 20 20 0t20 0")).toEqual(draw("M0 0Q10 20 20 0Q30-20 40 0"));
  });

  test("short number forms and arc flags without spaces", () => {
    expect(draw("M.5.5L1e1-1-2 3").strokes[0]!.at(-1)).toEqual([-2, 3]);
    expect(draw("M0 0a1 1 0 012 2")).toEqual(draw("M0 0a1 1 0 0 1 2 2"));
  });

  test("a rotated arc with radii too small is scaled up and stays on its ellipse", () => {
    const [points] = draw("M0 0A2 1 30 0 1 80 40").strokes;
    const phi = Math.PI / 6;
    // The ends lie opposite each other, so the centre is half way and the radii are 2k and k.
    const u = 40 * Math.cos(phi) + 20 * Math.sin(phi), v = 20 * Math.cos(phi) - 40 * Math.sin(phi);
    const k = Math.hypot(u / 2, v);
    for (const [x, y] of points!) {
      const a = (x - 40) * Math.cos(phi) + (y - 20) * Math.sin(phi), b = (y - 20) * Math.cos(phi) - (x - 40) * Math.sin(phi);
      expect(Math.abs(Math.hypot(a / (2 * k), b / k) - 1) * k).toBeLessThan(0.001);
    }
    expect(draw("M0 0A0 5 0 0 1 10 0")).toEqual(draw("M0 0L10 0"));
  });

  test("a cusp inside one curve is a point of its own, three times", () => {
    const [points] = draw("M0 0C100 100 0 100 100 0").strokes;
    expect(times(points!, [50, 75])).toBe(3);
    const [back] = draw("M0 0Q100 0 0 0").strokes;
    expect(times(back!, [50, 0])).toBe(3);
  });

  test("subpaths are strokes of their own; a lone M is none and a dot is one", () => {
    const { strokes, points } = draw("M1 1M10 10h0M20 20zM0 0h4zl0 4M9 9");
    expect(strokes.slice(0, 2)).toEqual([Array(3).fill([10, 10]), Array(3).fill([20, 20])]);
    expect(strokes).toHaveLength(4);
    expect([strokes[3]![0], strokes[3]!.at(-1)]).toEqual([[0, 0], [0, 4]]);
    expect(points).toBe(strokes.reduce((sum, s) => sum + s.length, 0));
  });

  test("no string makes it throw", () => {
    for (const text of ["M", "M0 0C", "M0 0a", "<svg>", "<<<", "\u0000", "M0 0".repeat(10000), "<g ".repeat(10000)]) {
      expect(() => [pathToStrokes(text, PLAIN), svgToPath(text)]).not.toThrow();
    }
  });
});

describe("svgToPath", () => {
  test("case 11: shapes come out in their order, the rest is skipped", () => {
    const result = svgToPath(`<?xml version="1.0"?><!DOCTYPE svg><!-- a <use> here -->
      <svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 200 100">
        <title>a &lt;b> and <![CDATA[<use>]]></title><defs><use href="#a"/></defs><style><![CDATA[ path { fill: none } ]]></style>
        <sodipodi:namedview/><rect display="none" width="5" height="5"/>
        <g id="x>y"><path d="m10 10 5 0"/><circle cx="50" cy="50" r="10"/></g>
        <rect x="1" y="2" width="3" height="4px"/><path d='m1 1 2 0'/>
      </svg>`);
    expect(result).toEqual({
      ok: true,
      viewBox: [0, 0, 200, 100],
      path: "m10 10 5 0M60 50A10 10 0 0 1 40 50A10 10 0 0 1 60 50ZM1 2H4V6H1ZM0 0m1 1 2 0",
    });
    if (result.ok) expect(draw(result.path).strokes.at(-1)!.slice(-1)).toEqual([[3, 1]]);
  });

  test("line, polyline, polygon, ellipse and a rounded rect; width and height make the viewBox", () => {
    const result = svgToPath(`<svg width="40px" height="20"><line x2="4"/><polyline points="0,0 1,1"/>
      <polygon points="0 0 2 0 2 2"/><ellipse cx="5" cy="5" rx="3" ry="2"/><rect width="10" height="8" rx="2"/></svg>`);
    expect(result).toEqual({
      ok: true,
      viewBox: [0, 0, 40, 20],
      path: "M0 0L4 0M0 0 1 1M0 0 2 0 2 2ZM8 5A3 2 0 0 1 2 5A3 2 0 0 1 8 5Z" +
        "M2 0H8A2 2 0 0 1 10 2V6A2 2 0 0 1 8 8H2A2 2 0 0 1 0 6V2A2 2 0 0 1 2 0Z",
    });
    expect(svgToPath("<svg><line x2='1'/></svg>")).toEqual({ ok: true, path: "M0 0L1 0" });
  });

  test("case 12: a transform is an error", () => {
    for (const svg of ['<svg><g transform="scale(2)"><line x2="1"/></g></svg>', '<svg transform="scale(2)"><line x2="1"/></svg>']) {
      expect(svgToPath(svg)).toEqual({ ok: false, error: '"transform" in the SVG is not supported; apply it first.' });
    }
  });

  test("a transform in a style is the same error", () => {
    expect(svgToPath('<svg><rect style="fill:red; transform : rotate(45deg)" width="1" height="1"/></svg>'))
      .toEqual({ ok: false, error: '"transform" in the SVG is not supported; apply it first.' });
  });

  test("display:none in a style is skipped", () => {
    expect(svgToPath('<svg><g style="display: none"><use/></g><line x2="1"/></svg>')).toEqual({ ok: true, path: "M0 0L1 0" });
  });

  test("transform-box and transform-origin alone are no error", () => {
    expect(svgToPath('<svg><line style="transform-box:fill-box;transform-origin:center" x2="1"/></svg>'))
      .toEqual({ ok: true, path: "M0 0L1 0" });
  });

  test.each(["use", "text", "image", "foreignObject", "symbol", "svg"])("%s is named in the error", (name) => {
    expect(svgToPath(`<svg><${name}/></svg>`)).toEqual({ ok: false, error: `"${name}" in the SVG is not supported.` });
  });

  test.each([
    "", "M0 0L1 1", "<html></html>", "<svg>", "<svg></g></svg>", "<svg/><svg/>", "<svg></svg>",
    '<svg><rect width="50%" height="1"/></svg>', '<svg><circle r="2em"/></svg>', '<svg><circle r="-2"/></svg>',
    '<svg><polyline points="1 2 3"/></svg>', '<svg><path d="L1 1"/></svg>', '<svg viewBox="0 0 1"><line x2="1"/></svg>',
    `<svg>${" ".repeat(2_000_000)}</svg>`,
  ])("a faulty SVG is an error (%#)", (svg) => {
    expect(svgToPath(svg)).toMatchObject({ ok: false, error: expect.any(String) });
  });

  const digits = "1".repeat(100_000);
  test.each([
    ["spaces in a length", `<svg><rect width="1${" ".repeat(100_000)}x" height="1"/></svg>`, /^width=".*in the SVG is not supported/],
    ["comments left open in a style", `<svg><path style="${"/* ".repeat(66_000)}" d="M0 0L1 1"/></svg>`, null],
    ["digits in points", `<svg><polyline points="${digits}x 1"/></svg>`, /^"1{20}" in the SVG is not a number\.$/],
    ["digits in path data", `<svg><path d="M${digits}x 0"/></svg>`, /^The path is wrong at character 2/],
  ])("hostile %s takes under 200 ms", (_name, svg, error) => {
    const began = performance.now();
    const got = svgToPath(svg);
    expect(performance.now() - began).toBeLessThan(200);
    if (error) expect(got).toMatchObject({ ok: false, error: expect.stringMatching(error) });
    else expect(got).toMatchObject({ ok: true, path: "M0 0L1 1" });
  });
});

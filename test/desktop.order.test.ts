import { expect, test } from "bun:test";
import { orderStrokes } from "../src/desktop/desktop.order.ts";
import { pathToStrokes } from "../src/desktop/desktop.path.ts";

type Pt = [number, number];

const strokesOf = (path: string): Pt[][] => {
  const r = pathToStrokes(path, { box: null, margin: 0, flat: 0.1, gap: 2 });
  if (!r.ok) throw new Error(r.error);
  return r.strokes;
};
const places = (s: Pt[]) => [...new Set(s.map(String))].sort();
/** How often the place comes in a row, at its longest. */
const inARow = (s: Pt[], p: Pt) => Math.max(...s.map(String).join(";").split(";").reduce<number[]>((runs, q) => (q === String(p) ? [...runs.slice(0, -1), runs.at(-1)! + 1] : [...runs, 0]), [0]));

/** The test's own measure of "on": near the ink, or inside a closed line. */
function on([x, y]: Pt, line: Pt[], near: number): boolean {
  const closed = Math.hypot(line[0]![0] - line.at(-1)![0], line[0]![1] - line.at(-1)![1]) < 0.01;
  let inside = false;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1]!, [bx, by] = line[i]!;
    const length = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = length ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length)) : 0;
    if (Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)) < near) return true;
    if (closed && ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) inside = !inside;
  }
  return inside;
}
const onInk = (strokes: Pt[][], near: number) =>
  strokes.flatMap((s, i) => strokes.slice(0, i).flatMap((before, j) => (on(s[0]!, before, near) ? [[i, j]] : [])));

test("lines that do not touch stay as they are", () => {
  const given = strokesOf("M0 0H50M0 100H50");
  expect(orderStrokes(given, 5)).toEqual(given);
});

test("a flag that begins on a mast goes before the mast", () => {
  const [mast, flag] = strokesOf("M50 100V0M50 0L80 10L50 20");
  expect(orderStrokes([mast!, flag!], 5)).toEqual([flag!, mast!]);
});

test("two lines from one place: one comes out reversed, and neither begins on ink", () => {
  const [across, down] = strokesOf("M0 0H100M0 0V100");
  const got = orderStrokes([across!, down!], 5);
  expect(got).toEqual([across!, [...down!].reverse()]);
  expect(onInk(got, 5)).toEqual([]);
});

test("circles inside a closed hull go before the hull", () => {
  const circle = (x: number) => `M${x + 5} 50A5 5 0 0 1 ${x - 5} 50A5 5 0 0 1 ${x + 5} 50Z`;
  const [hull, one, two] = strokesOf(`M0 0H200V100H0Z${circle(40)}${circle(80)}`);
  expect(orderStrokes([hull!, one!, two!], 5)).toEqual([one!, two!, hull!]);
});

test("a closed line begins elsewhere, still ends where it begins and keeps its corners", () => {
  const [square, hook] = strokesOf("M0 0H100V100H0ZM50 0H0V50");
  const [first, turned] = orderStrokes([square!, hook!], 5);
  expect(first).toEqual(hook!);
  expect(turned![0]).not.toEqual([0, 0]);
  expect(turned!.at(-1)).toEqual(turned![0]!);
  expect(inARow(turned!, turned![0]!)).toBe(3);
  for (const corner of [[0, 0], [100, 0], [100, 100], [0, 100]] as Pt[]) expect(inARow(turned!, corner)).toBe(3);
  expect(places(turned!)).toEqual(places(square!));
});

test("lines that begin and end on each other are both kept", () => {
  const given = strokesOf("M0 0H100V100M100 100H0V0");
  const got = orderStrokes(given, 5);
  expect(got.map(places).sort()).toEqual(given.map(places).sort());
});

test("nothing, one line and a dot come back as they were; a dot inside a shape goes first", () => {
  expect(orderStrokes([], 5)).toEqual([]);
  for (const path of ["M0 0H50", "M5 5Z"]) expect(orderStrokes(strokesOf(path), 5)).toEqual(strokesOf(path));
  const [square, dot] = strokesOf("M0 0H100V100H0ZM50 50Z");
  expect(orderStrokes([square!, dot!], 5)).toEqual([dot!, square!]);
});

const BOAT = [
  "M379 56 A24 24 0 1 1 331 56 A24 24 0 1 1 379 56 Z",
  "M355 24 L355 12 M355 88 L355 100 M387 56 L398 56 M323 56 L311 56 M378 33 L386 25 M332 79 L324 87 M378 79 L386 87 M332 33 L324 25",
  "M70 205 C110 225 270 225 330 190 C322 220 300 245 280 250 L120 250 C95 245 78 228 70 205 Z",
  "M84 222 C130 236 260 236 312 214",
  "M330 190 L384 164",
  "M150 212 L150 56 M235 212 L235 44",
  "M154 70 C185 95 200 140 205 190 C190 196 170 198 154 196 Z",
  "M146 78 C125 110 108 150 100 190 C115 196 132 198 146 196 Z",
  "M239 58 C272 85 292 130 300 180 C280 190 258 194 239 194 Z",
  "M231 66 C218 100 211 150 210 188 C217 191 224 192 231 192 Z",
  "M242 56 C300 90 345 130 372 166 C350 168 330 172 308 180",
  "M150 56 C158 50 166 62 176 54 L176 66 C166 74 158 62 150 68",
  "M235 44 C243 38 251 50 261 42 L261 54 C251 62 243 50 235 56",
  "M134 238 A4 4 0 1 1 126 238 A4 4 0 1 1 134 238 Z M164 240 A4 4 0 1 1 156 240 A4 4 0 1 1 164 240 Z M194 241 A4 4 0 1 1 186 241 A4 4 0 1 1 194 241 Z M224 240 A4 4 0 1 1 216 240 A4 4 0 1 1 224 240 Z M254 238 A4 4 0 1 1 246 238 A4 4 0 1 1 254 238 Z",
  "M20 262 C35 250 50 250 65 262 S95 274 110 262 S140 250 155 262 S185 274 200 262 S230 250 245 262 S275 274 290 262 S320 250 335 262 S365 274 380 262",
  "M40 280 C55 268 70 268 85 280 S115 292 130 280 S160 268 175 280 S205 292 220 280 S250 268 265 280 S295 292 310 280 S340 268 355 280",
  "M30 60 Q40 48 50 60 Q60 48 70 60 M56 92 Q63 83 70 92 Q77 83 84 92",
].join(" ");

test("in a drawing of a boat no line begins on one drawn before it", () => {
  const given = strokesOf(BOAT);
  expect(onInk(given, 7).length).toBeGreaterThan(0);
  const got = orderStrokes(given, 7);
  expect(onInk(got, 7)).toEqual([]);
  expect(got.map(places).sort()).toEqual(given.map(places).sort());
});

test("400 lines with 20,000 points are ordered quickly", () => {
  // Rings inside one another: every beginning has to be measured against many whole lines.
  const rings = Array.from({ length: 400 }, (_, i) => Array.from({ length: 50 }, (_, k): Pt => {
    const angle = ((k % 49) / 49) * 2 * Math.PI, r = 20 + i;
    return [r * Math.cos(angle), r * Math.sin(angle)];
  }));
  for (const ring of rings) ring[49] = ring[0]!;
  const start = performance.now();
  expect(orderStrokes(rings, 5)).toHaveLength(400);
  const ms = performance.now() - start;
  console.log(`400 lines, 20,000 points: ${ms.toFixed(0)} ms`);
  expect(ms).toBeLessThan(1_500);
});

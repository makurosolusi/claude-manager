// SVG path data, or a simple SVG file, to the exact points a mouse has to visit. Pure.
import type { Box } from "./desktop.types.ts";

export const STROKES_MAX = 400, POINTS_MAX = 20_000;
const SVG_CHARS_MAX = 2_000_000;
const NUMBER_MAX = 1e9, NUMBER_CHARS_MAX = 64;
const STEP_MIN = 0.5;
// A straight line needs no points for its shape; three steps in one keep the pen moving evenly.
const STRAIGHT = 3;
const CORNER_COS = Math.cos((20 * Math.PI) / 180);
const NOTHING = "The path draws nothing.";

type Pt = [number, number];
type Line = { k: "L"; a: Pt; b: Pt };
type Cubic = { k: "C"; a: Pt; c1: Pt; c2: Pt; b: Pt };
type Arc = { k: "A"; a: Pt; b: Pt; c: Pt; rx: number; ry: number; cos: number; sin: number; from: number; sweep: number };
type Seg = Line | Cubic | Arc;
/** drawn: something followed the M, so it is a stroke (without segments: a dot). */
type Sub = { start: Pt; segs: Seg[]; drawn: boolean };

/** A fault in what was given: the message is for the caller. */
class Bad extends Error {}

function attempt<T>(run: () => T): T | { ok: false; error: string } {
  try {
    return run();
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message };
    throw new Error("desktop path: could not read the drawing", { cause: e });
  }
}

// ---- path data ----

const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

function reader(text: string) {
  let i = 0;
  const space = () => { while (i < text.length && " \t\r\n\f".includes(text[i]!)) i++; };
  const fail = (): never => {
    const what = i < text.length ? JSON.stringify(text[i]) : "it ends too soon";
    throw new Bad(`The path is wrong at character ${i + 1}: ${what}.`);
  };
  const comma = () => { space(); if (text[i] === ",") { i++; space(); } };
  const number = (first: boolean): number => {
    if (first) space(); else comma();
    NUMBER.lastIndex = i;
    const found = NUMBER.exec(text);
    if (!found || found[0].length > NUMBER_CHARS_MAX || !(Math.abs(Number(found[0])) <= NUMBER_MAX)) return fail();
    i = NUMBER.lastIndex;
    return Number(found[0]);
  };
  const flag = (): boolean => {
    comma();
    if (text[i] !== "0" && text[i] !== "1") fail();
    return text[i++] === "1";
  };
  const command = (): string | null => {
    space();
    if (i >= text.length) return null;
    if (!"MmLlHhVvCcSsQqTtAaZz".includes(text[i]!)) fail();
    return text[i++]!;
  };
  /** Whether the same command goes on with more arguments. */
  const more = (): boolean => {
    const before = i;
    comma();
    if (/[0-9+.-]/.test(text[i] ?? "")) return true;
    i = before;
    return false;
  };
  return { space, fail, number, flag, command, more };
}

const same = (a: Pt, b: Pt) => a[0] === b[0] && a[1] === b[1];
const towards = (a: Pt, b: Pt, part: number): Pt => [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part];

/** The SVG rules for an arc given by its ends (SVG 1.1, F.6). */
function arc(a: Pt, b: Pt, radiusX: number, radiusY: number, degrees: number, large: boolean, positive: boolean): Seg {
  let rx = Math.abs(radiusX), ry = Math.abs(radiusY);
  if (rx === 0 || ry === 0) return { k: "L", a, b };
  const phi = (degrees * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (a[0] - b[0]) / 2, dy = (a[1] - b[1]) / 2;
  const x = cos * dx + sin * dy, y = cos * dy - sin * dx;
  const grow = Math.hypot(x / rx, y / ry);
  if (grow > 1) { rx *= grow; ry *= grow; }
  const u = x / rx, v = y / ry;
  const off = (large === positive ? -1 : 1) * Math.sqrt(Math.max(0, 1 / (u * u + v * v) - 1));
  const cx = off * rx * v, cy = -off * ry * u;
  const c: Pt = [cos * cx - sin * cy + (a[0] + b[0]) / 2, sin * cx + cos * cy + (a[1] + b[1]) / 2];
  const from = Math.atan2((y - cy) / ry, (x - cx) / rx);
  let sweep = Math.atan2((-y - cy) / ry, (-x - cx) / rx) - from;
  if (positive && sweep < 0) sweep += 2 * Math.PI;
  if (!positive && sweep > 0) sweep -= 2 * Math.PI;
  return { k: "A", a, b, c, rx, ry, cos, sin, from, sweep };
}

function parsePath(path: string): Sub[] {
  const read = reader(path);
  const subs: Sub[] = [];
  let at: Pt = [0, 0], start: Pt = [0, 0];
  let sub: Sub | null = null;
  let cubicControl: Pt | null = null, quadControl: Pt | null = null;
  const open = (): Sub => {
    if (!sub) subs.push((sub = { start: at, segs: [], drawn: false }));
    return sub;
  };
  const add = (seg: Seg) => {
    const s = open();
    s.drawn = true;
    const still = same(seg.a, seg.b) && (seg.k !== "C" || (same(seg.a, seg.c1) && same(seg.a, seg.c2)));
    if (!still) s.segs.push(seg);
    at = seg.b;
  };
  for (let letter = read.command(); letter !== null; letter = read.command()) {
    let name = letter.toUpperCase();
    if (!subs.length && name !== "M") throw new Bad(`The path is wrong: it must start with "M", not "${letter}".`);
    if (name === "Z") {
      open().drawn = true;
      if (!same(at, start)) add({ k: "L", a: at, b: start });
      at = start;
      sub = null;
      cubicControl = quadControl = null;
      continue;
    }
    const relative = letter !== name;
    let first = true;
    do {
      const next = (): number => {
        const n = read.number(first);
        first = false;
        return n;
      };
      const x = (): number => next() + (relative ? at[0] : 0);
      const y = (): number => next() + (relative ? at[1] : 0);
      const pair = (): Pt => [x(), y()];
      const mirrored = (c: Pt | null): Pt => (c ? towards(c, at, 2) : at);
      let cubic: Pt | null = null, quad: Pt | null = null;
      if (name === "M") {
        at = start = pair();
        sub = null;
        open();
        name = "L";
      } else if (name === "L") add({ k: "L", a: at, b: pair() });
      else if (name === "H") add({ k: "L", a: at, b: [x(), at[1]] });
      else if (name === "V") add({ k: "L", a: at, b: [at[0], y()] });
      else if (name === "C" || name === "S") {
        const c1 = name === "C" ? pair() : mirrored(cubicControl);
        const c2 = pair();
        cubic = c2;
        add({ k: "C", a: at, c1, c2, b: pair() });
      } else if (name === "Q" || name === "T") {
        const q: Pt = name === "Q" ? pair() : mirrored(quadControl);
        const b = pair();
        quad = q;
        add({ k: "C", a: at, c1: towards(at, q, 2 / 3), c2: towards(b, q, 2 / 3), b });
      } else {
        const rx = next(), ry = next(), turn = next();
        const large = read.flag(), positive = read.flag();
        const b = pair();
        // By the SVG rules an arc to where it starts is left out.
        if (same(at, b)) open().drawn = true;
        else add(arc(at, b, rx, ry, turn, large, positive));
      }
      cubicControl = cubic;
      quadControl = quad;
    } while (read.more());
  }
  return subs.filter((s) => s.drawn);
}

// ---- the curves ----

/** The point (order 0) or a derivative (1, 2) of a part at t in 0…1. */
function value(s: Seg, t: number, order: 0 | 1 | 2): Pt {
  if (s.k === "L") return order === 0 ? towards(s.a, s.b, t) : order === 1 ? [s.b[0] - s.a[0], s.b[1] - s.a[1]] : [0, 0];
  if (s.k === "C") {
    const u = 1 - t;
    const axis = (i: 0 | 1): number => {
      const a = s.a[i], b = s.c1[i], c = s.c2[i], d = s.b[i];
      if (order === 0) return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
      if (order === 1) return 3 * (u * u * (b - a) + 2 * u * t * (c - b) + t * t * (d - c));
      return 6 * (u * (c - 2 * b + a) + t * (d - 2 * c + b));
    };
    return [axis(0), axis(1)];
  }
  const angle = s.from + s.sweep * t + (order * Math.PI) / 2;
  const scale = order === 0 ? 1 : s.sweep ** order;
  const x = s.rx * Math.cos(angle) * scale, y = s.ry * Math.sin(angle) * scale;
  const p: Pt = [s.cos * x - s.sin * y, s.sin * x + s.cos * y];
  return order === 0 ? [p[0] + s.c[0], p[1] + s.c[1]] : p;
}

function roots(a: number, b: number, c: number): number[] {
  if (Math.abs(a) <= 1e-12 * (Math.abs(b) + Math.abs(c))) return b ? [-c / b] : [];
  const under = b * b - 4 * a * c;
  if (under < -1e-9 * b * b) return [];
  const root = Math.sqrt(Math.max(0, under));
  return [(-b - root) / (2 * a), (-b + root) / (2 * a)];
}

/** 0, the places where x or y turns back (every cusp is one of them), 1. */
function cuts(s: Seg): number[] {
  const found: number[] = [];
  if (s.k === "C") {
    for (const i of [0, 1] as const) {
      const d0 = s.c1[i] - s.a[i], d1 = s.c2[i] - s.c1[i], d2 = s.b[i] - s.c2[i];
      found.push(...roots(d0 - 2 * d1 + d2, 2 * (d1 - d0), d0));
    }
  } else if (s.k === "A") {
    for (const base of [Math.atan2(-s.ry * s.sin, s.rx * s.cos), Math.atan2(s.ry * s.cos, s.rx * s.sin)]) {
      for (let k = -3; k <= 3; k++) found.push((base + k * Math.PI - s.from) / s.sweep);
    }
  }
  // A cusp is found twice (by x and by y, or as a double root): once is enough.
  const inner = found.filter((t) => t > 1e-6 && t < 1 - 1e-6).sort((a, b) => a - b);
  return [0, ...inner.filter((t, i) => i === 0 || t - inner[i - 1]! > 1e-6), 1];
}

// ---- fitting ----

function bounds(subs: Sub[]): Box {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const take = ([x, y]: Pt) => {
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  };
  for (const sub of subs) {
    take(sub.start);
    for (const seg of sub.segs) {
      take(seg.b);
      for (const t of cuts(seg)) take(value(seg, t, 0));
    }
  }
  return [left, top, right - left, bottom - top];
}

function fitted(subs: Sub[], box: Box, viewBox: Box | undefined, margin: number): Sub[] {
  const [fx, fy, fw, fh] = viewBox ?? bounds(subs);
  if (!(fw >= 0 && fh >= 0 && Number.isFinite(fx + fy + fw + fh))) throw new Bad("The viewBox is wrong.");
  const [x, y, w, h] = box;
  const wide = (w * (1 - 2 * margin)) / fw, high = (h * (1 - 2 * margin)) / fh;
  const scale = fw > 0 && fh > 0 ? Math.min(wide, high) : fw > 0 ? wide : fh > 0 ? high : 1;
  const map = (p: Pt): Pt => [x + w / 2 + (p[0] - fx - fw / 2) * scale, y + h / 2 + (p[1] - fy - fh / 2) * scale];
  const seg = (s: Seg): Seg => {
    if (s.k === "L") return { k: "L", a: map(s.a), b: map(s.b) };
    if (s.k === "C") return { k: "C", a: map(s.a), c1: map(s.c1), c2: map(s.c2), b: map(s.b) };
    return { ...s, a: map(s.a), b: map(s.b), c: map(s.c), rx: s.rx * scale, ry: s.ry * scale };
  };
  return subs.map((sub) => ({ start: map(sub.start), segs: sub.segs.map(seg), drawn: true }));
}

// ---- points ----

type Fineness = { flat: number; gap: number };

const speed = (s: Seg, t: number) => Math.hypot(...value(s, t, 1));

/** The longest step at t: a line through every third point stays within 3 * flat of the curve. */
function stepAt(s: Seg, t: number, { flat, gap }: Fineness): number {
  const [dx, dy] = value(s, t, 1), [ex, ey] = value(s, t, 2);
  const cross = Math.abs(dx * ey - dy * ex);
  if (cross === 0) return gap;
  const radius = Math.hypot(dx, dy) ** 3 / cross;
  // Always below sqrt(8 * radius * flat), the bound for a line through neighbouring points.
  return Math.min(gap, Math.max(STEP_MIN, Math.sqrt(8 * radius * 3 * flat) / 3));
}

const straightSteps = (s: Line, fine: Fineness) => Math.ceil(speed(s, 0) / (STRAIGHT * fine.gap));

/** How many points a part will need, without making them. */
function estimate(s: Seg, fine: Fineness): number {
  if (s.k === "L") return straightSteps(s, fine);
  const samples = 32;
  let sum = 0;
  const at = cuts(s);
  for (let i = 1; i < at.length; i++) {
    const width = (at[i]! - at[i - 1]!) / samples;
    for (let j = 0; j < samples; j++) {
      const t = at[i - 1]! + (j + 0.5) * width;
      sum += (speed(s, t) * width) / stepAt(s, t, fine);
    }
  }
  return Math.ceil(sum);
}

/** The points after `from` up to and including `to`. */
function walk(s: Seg, from: number, to: number, fine: Fineness, out: Pt[]): void {
  const end: Pt = to === 1 ? s.b : value(s, to, 0);
  if (s.k === "L") {
    const n = Math.max(1, straightSteps(s, fine));
    for (let i = 1; i < n; i++) out.push(towards(s.a, s.b, i / n));
  } else {
    let t = from;
    while (t < to) {
      let width = Math.min(to - t, (to - from) / 4, stepAt(s, t, fine) / speed(s, t));
      for (;;) {
        const middle = t + width / 2, next = t + width;
        const length = (width / 6) * (speed(s, t) + 4 * speed(s, middle) + speed(s, next));
        const allowed = Math.min(stepAt(s, t, fine), stepAt(s, middle, fine), stepAt(s, next, fine));
        if (length <= allowed || width < 1e-9) break;
        width *= Math.max(0.5, (0.999 * allowed) / length);
      }
      t = to - t - width < 1e-12 ? to : t + width;
      if (t < to) out.push(value(s, t, 0));
    }
  }
  out.push(end);
}

/** The direction of travel just after (side 1) or just before (side -1) t. */
function heading(s: Seg, t: number, side: 1 | -1): Pt {
  const p = value(s, t, 0), q = value(s, t + side * 1e-4, 0);
  const x = side * (q[0] - p[0]), y = side * (q[1] - p[1]);
  const length = Math.hypot(x, y) || 1;
  return [x / length, y / length];
}

function stroke(sub: Sub, fine: Fineness): Pt[] {
  if (!sub.segs.length) return [sub.start, sub.start, sub.start];
  const first = sub.segs[0]!.a;
  const out: Pt[] = [first, first, first];
  const thrice = () => {
    const last = out[out.length - 1]!;
    out.push(last, last);
  };
  let arriving: Pt | null = null;
  for (const seg of sub.segs) {
    const at = cuts(seg);
    for (let i = 1; i < at.length; i++) {
      const leaving = heading(seg, at[i - 1]!, 1);
      if (arriving && arriving[0] * leaving[0] + arriving[1] * leaving[1] < CORNER_COS) thrice();
      walk(seg, at[i - 1]!, at[i]!, fine, out);
      arriving = heading(seg, at[i]!, -1);
    }
  }
  thrice();
  return out;
}

const count = (n: number) => n.toLocaleString("en-US");

function tooMany(points: number): Bad {
  if (!Number.isFinite(points)) return new Bad("The path's numbers are too large.");
  return new Bad(`This drawing needs ${count(points)} points; at most ${count(POINTS_MAX)} fit in one step. Draw it smaller or in parts.`);
}

/** box null: the numbers stay as they are. margin: part left free on each side. flat: furthest a line may lie off the curve; gap: longest step on a curve; a straight line takes three times that. Both in the unit of the box. */
export function pathToStrokes(path: string, fit: { box: Box | null; viewBox?: Box; margin: number; flat: number; gap: number }):
  { ok: true; strokes: [number, number][][]; points: number } | { ok: false; error: string } {
  return attempt(() => {
    if (!(fit.flat > 0 && fit.gap > 0)) throw new Bad("flat and gap must be above 0.");
    let subs = parsePath(path);
    if (!subs.length) throw new Bad(NOTHING);
    if (subs.length > STROKES_MAX) throw new Bad(`This drawing has ${count(subs.length)} lines; at most ${STROKES_MAX} fit in one step.`);
    if (fit.box) subs = fitted(subs, fit.box, fit.viewBox, fit.margin);
    let expected = 0;
    for (const sub of subs) for (const seg of sub.segs) expected += estimate(seg, fit);
    // Far over the limit: report the estimate instead of building the points.
    if (!(expected <= 2 * POINTS_MAX)) throw tooMany(expected);
    const strokes = subs.map((sub) => stroke(sub, fit));
    const points = strokes.reduce((sum, s) => sum + s.length, 0);
    if (points > POINTS_MAX) throw tooMany(points);
    return { ok: true as const, strokes, points };
  });
}

// ---- SVG ----

type Attrs = Map<string, string>;

const SHAPES = new Set(["path", "line", "polyline", "polygon", "rect", "circle", "ellipse"]);
const SKIPPED = new Set(["title", "desc", "metadata", "defs", "style", "linearGradient", "radialGradient", "clipPath", "mask", "pattern", "marker", "filter"]);
const MARKUP = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE(?:[^[>]|\[[^\]]*\])*>/y;
const TAG = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=/<>"']+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** A number, also as px. Spaces and unit are cut off by hand: a pattern for them takes quadratic time on a long run. */
function numberOf(text: string): number | undefined {
  let plain = text.trim();
  if (plain.endsWith("px")) plain = plain.slice(0, -2).trimEnd();
  const n = plain.length <= NUMBER_CHARS_MAX && PLAIN_NUMBER.test(plain) ? Number(plain) : NaN;
  return Math.abs(n) <= NUMBER_MAX ? n : undefined;
}

function length(attrs: Attrs, name: string): number | undefined {
  const text = attrs.get(name);
  if (text === undefined || text === "auto") return undefined;
  const n = numberOf(text);
  if (n === undefined) throw new Bad(`${name}="${text.slice(0, 20)}" in the SVG is not supported; use plain numbers or px.`);
  return n;
}

function size(attrs: Attrs, name: string): number | undefined {
  const n = length(attrs, name);
  if (n !== undefined && n < 0) throw new Bad(`${name} in the SVG must not be negative.`);
  return n;
}

function list(text: string): number[] {
  const parts = text.trim().split(/[\s,]+/).filter(Boolean);
  return parts.map((part) => {
    const n = numberOf(part);
    if (n === undefined) throw new Bad(`"${part.slice(0, 20)}" in the SVG is not a number.`);
    return n;
  });
}

function oval(cx: number, cy: number, rx: number, ry: number): string {
  if (!(rx > 0 && ry > 0)) return "";
  return `M${cx + rx} ${cy}A${rx} ${ry} 0 0 1 ${cx - rx} ${cy}A${rx} ${ry} 0 0 1 ${cx + rx} ${cy}Z`;
}

function rect(a: Attrs): string {
  const x = length(a, "x") ?? 0, y = length(a, "y") ?? 0;
  const w = size(a, "width") ?? 0, h = size(a, "height") ?? 0;
  if (!(w > 0 && h > 0)) return "";
  const givenX = size(a, "rx"), givenY = size(a, "ry");
  const rx = Math.min(givenX ?? givenY ?? 0, w / 2), ry = Math.min(givenY ?? givenX ?? 0, h / 2);
  if (!(rx > 0 && ry > 0)) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
  const corner = (toX: number, toY: number) => `A${rx} ${ry} 0 0 1 ${toX} ${toY}`;
  return `M${x + rx} ${y}H${x + w - rx}${corner(x + w, y + ry)}V${y + h - ry}${corner(x + w - rx, y + h)}` +
    `H${x + rx}${corner(x, y + h - ry)}V${y + ry}${corner(x + rx, y)}Z`;
}

function shape(name: string, a: Attrs): string {
  const at = (key: string) => length(a, key) ?? 0;
  if (name === "path") {
    const d = (a.get("d") ?? "").trim();
    if (d) parsePath(d);
    return d;
  }
  if (name === "line") return `M${at("x1")} ${at("y1")}L${at("x2")} ${at("y2")}`;
  if (name === "rect") return rect(a);
  if (name === "circle") return oval(at("cx"), at("cy"), size(a, "r") ?? 0, size(a, "r") ?? 0);
  if (name === "ellipse") {
    const rx = size(a, "rx"), ry = size(a, "ry");
    return oval(at("cx"), at("cy"), rx ?? ry ?? 0, ry ?? rx ?? 0);
  }
  const points = list(a.get("points") ?? "");
  if (points.length % 2) throw new Bad(`"points" in the SVG has an odd count of numbers.`);
  if (!points.length) return "";
  return `M${points.join(" ")}${name === "polygon" ? "Z" : ""}`;
}

function frame(root: Attrs): Box | undefined {
  const text = root.get("viewBox");
  if (text !== undefined) {
    const [x, y, w, h, extra] = list(text);
    if (h === undefined || extra !== undefined || !(w! >= 0 && h >= 0)) throw new Bad("The viewBox of the SVG is wrong.");
    return [x!, y!, w!, h];
  }
  const w = numberOf(root.get("width") ?? ""), h = numberOf(root.get("height") ?? "");
  return w !== undefined && h !== undefined && w >= 0 && h >= 0 ? [0, 0, w, h] : undefined;
}

/** CSS without its comments; one left open runs to the end. One pass: a pattern looks for the end again from every start. */
function uncommented(css: string): string {
  let out = "", from = 0;
  for (let open = css.indexOf("/*"); open >= 0; open = css.indexOf("/*", from)) {
    out += css.slice(from, open);
    const close = css.indexOf("*/", open + 2);
    if (close < 0) return out;
    from = close + 2;
  }
  return out + css.slice(from);
}

/** The declarations of a style attribute, by property name. */
function styleOf(attrs: Attrs): Attrs {
  const found: Attrs = new Map();
  for (const declaration of uncommented(attrs.get("style") ?? "").split(";")) {
    const colon = declaration.indexOf(":");
    if (colon > 0) found.set(declaration.slice(0, colon).trim().toLowerCase(), declaration.slice(colon + 1).trim().toLowerCase());
  }
  return found;
}

function readSvg(svg: string): { path: string; viewBox?: Box } {
  const open: { name: string; skip: boolean }[] = [];
  const parts: string[] = [];
  let root: Attrs | undefined;
  for (let i = svg.indexOf("<"); i >= 0; i = svg.indexOf("<", i)) {
    MARKUP.lastIndex = TAG.lastIndex = i;
    if (MARKUP.test(svg)) {
      i = MARKUP.lastIndex;
      continue;
    }
    const tag = TAG.exec(svg);
    if (!tag) throw new Bad(`The SVG is wrong at character ${i + 1}.`);
    i = TAG.lastIndex;
    const [, closing, fullName, attrText, selfClosing] = tag;
    const name = fullName!.replace(/^svg:/, "");
    if (closing) {
      if (open.pop()?.name !== name) throw new Bad(`The SVG is wrong: "${name}" is closed but not open.`);
      continue;
    }
    const attrs: Attrs = new Map();
    for (const [, key, double, single] of attrText!.matchAll(ATTR)) attrs.set(key!, double ?? single ?? "");
    if (!root && name !== "svg") throw new Bad("This is not an SVG.");
    if (root && !open.length) throw new Bad("The SVG has more than one root.");
    // Names with a prefix are an editor's own notes; they draw nothing.
    const style = styleOf(attrs);
    const hidden = attrs.get("display") === "none" || /^none\b/.test(style.get("display") ?? "");
    const skip = (open.at(-1)?.skip ?? false) || SKIPPED.has(name) || name.includes(":") || hidden;
    if (!skip) {
      if (!SHAPES.has(name) && name !== "g" && !(name === "svg" && !root)) throw new Bad(`"${name}" in the SVG is not supported.`);
      if (attrs.has("transform") || style.has("transform")) throw new Bad(`"transform" in the SVG is not supported; apply it first.`);
      if (SHAPES.has(name)) {
        let d = shape(name, attrs);
        // A leading "m" is absolute at the start of a path, and must stay so behind another one.
        if (d.startsWith("m") && parts.length) d = `M0 0${d}`;
        if (d) parts.push(d);
      }
    }
    root ??= attrs;
    if (!selfClosing) open.push({ name, skip });
  }
  if (!root) throw new Bad("This is not an SVG.");
  if (open.length) throw new Bad("The SVG is not complete.");
  if (!parts.length) throw new Bad(NOTHING);
  const viewBox = frame(root);
  return { path: parts.join(""), ...(viewBox && { viewBox }) };
}

export function svgToPath(svg: string): { ok: true; path: string; viewBox?: Box } | { ok: false; error: string } {
  return attempt(() => {
    if (svg.length > SVG_CHARS_MAX) throw new Bad(`The SVG is too long; at most ${count(SVG_CHARS_MAX)} characters.`);
    return { ok: true as const, ...readSvg(svg) };
  });
}

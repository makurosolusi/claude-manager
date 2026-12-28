// The order in which the lines of a drawing go out. Some apps move a line when a drag begins on it, so none should begin on ink already drawn. Pure.
type Pt = [number, number];

/** A line whose ends are this close is closed, and may begin anywhere along itself. */
const CLOSED = 0.01;
/** Places a closed line may begin at, its own beginning included. */
const STARTS = 8;

type Line = { points: Pt[]; closed: boolean; left: number; top: number; right: number; bottom: number; handles: Pt[] };
/** One way to draw a line: where it begins, its points, and how many of the lines still left it begins on. */
type Way = { from: Pt; make: () => Pt[]; on: number };

const apart = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const same = (a: Pt, b: Pt) => a[0] === b[0] && a[1] === b[1];

function lineOf(points: Pt[]): Line {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [x, y] of points) {
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  // Where an app puts the handles of a selected line: a drag from one would resize it.
  const handles = [left, (left + right) / 2, right].flatMap((x) => [top, (top + bottom) / 2, bottom].map((y): Pt => [x, y]));
  return { points, closed: apart(points[0]!, points[points.length - 1]!) <= CLOSED, left, top, right, bottom, handles };
}

/** As given first. A turned line keeps the form of a stroke: each end three times, corners as they were. */
function waysOf({ points, closed }: Line): Way[] {
  const as = (from: Pt, make: () => Pt[]): Way => ({ from, make, on: 0 });
  const given = as(points[0]!, () => points);
  if (!closed) return [given, as(points[points.length - 1]!, () => [...points].reverse())];
  /** Each place once, with its repeats. */
  const runs: Pt[][] = [];
  for (const p of points) {
    const run = runs[runs.length - 1];
    if (run && same(run[0]!, p)) run.push(p);
    else runs.push([p]);
  }
  if (runs.length > 1 && same(runs[0]![0]!, runs[runs.length - 1]![0]!)) runs.pop();
  const places = new Set(Array.from({ length: STARTS }, (_, i) => Math.floor((i * runs.length) / STARTS)));
  places.delete(0);
  return [given, ...[...places].map((k) => {
    const p = runs[k]![0]!;
    return as(p, () => [p, p, p, ...runs.slice(k + 1).flat(), ...runs.slice(0, k).flat(), p, p, p]);
  })];
}

/** Whether a drag beginning at p would take hold of the line: near its ink, or inside it when it is closed. */
function liesOn(p: Pt, line: Line, near: number): boolean {
  const [x, y] = p;
  if (x < line.left - near || x > line.right + near || y < line.top - near || y > line.bottom + near) return false;
  let inside = false;
  let [ax, ay] = line.points[line.closed ? line.points.length - 1 : 0]!;
  for (const [bx, by] of line.points) {
    // Most sides pass well above or below p: they are neither near nor crossed, and skipping them keeps large drawings quick.
    if ((ay - y >= near && by - y >= near) || (y - ay >= near && y - by >= near)) {
      ax = bx; ay = by;
      continue;
    }
    const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
    const ox = x - ax - t * dx, oy = y - ay - t * dy;
    if (ox * ox + oy * oy < near * near) return true;
    // Even-odd: each side crossed to the right of p turns it over.
    if (line.closed && ay > y !== by > y && x < ax + (dx * (y - ay)) / dy) inside = !inside;
    ax = bx; ay = by;
  }
  return inside;
}

/** The same lines, ordered so that none begins on one before it; where no order does that, on as few as can be. `near` is in the unit of the points. */
export function orderStrokes(strokes: Pt[][], near: number): Pt[][] {
  const lines = strokes.map(lineOf);
  const ways = lines.map(waysOf);
  /** For each line, the ways of other lines that begin on it. */
  const under: Way[][] = lines.map(() => []);
  ways.forEach((own, a) => {
    for (const way of own) lines.forEach((line, b) => {
      if (a === b || !liesOn(way.from, line, near)) return;
      under[b]!.push(way);
      way.on++;
    });
  });
  // From the last line back: taking one away only frees the others, so this finds a free order whenever there is one.
  const left = [...lines.keys()].reverse();
  const out: Pt[][] = [];
  let next: Pt | undefined;
  while (left.length) {
    let best = { cost: Infinity, at: 0, way: ways[left[0]!]![0]! };
    left.forEach((a, at) => {
      const onHandle = next !== undefined && lines[a]!.handles.some((h) => apart(h, next!) < near);
      ways[a]!.forEach((way, i) => {
        // Fewest lines begun on, then clear of the next beginning, then as given.
        const cost = way.on * 4 + (onHandle ? 2 : 0) + (i ? 1 : 0);
        if (cost < best.cost) best = { cost, at, way };
      });
    });
    const [a] = left.splice(best.at, 1);
    for (const way of under[a!]!) way.on--;
    out.push(best.way.make());
    next = best.way.from;
  }
  return out.reverse();
}

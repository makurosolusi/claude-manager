import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import { arrowsOf } from "../src/web/components/gantt.arrows.tsx";
import { GanttLines, type GanttLinesProps } from "../src/web/components/journey.timeline.view.tsx";
import { TimelineDays } from "../src/web/components/journey.timeline.days.tsx";
import { PX_PER_DAY } from "../src/web/lib/gantt.scale.ts";
import { barText } from "../src/web/lib/journey.timeline.words.ts";
import type { TimelineRow } from "../src/tasks/timeline.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";

const DAY = 86_400_000;
const NOW = Date.now();
const FROM = NOW - 10 * DAY;
const row = (id: number, over: Partial<TimelineRow> = {}): TimelineRow => ({
  id, title: `task ${id}`, state: "working", status: "in_progress", askedAt: NOW - 3 * DAY, closedAt: null,
  pieces: [{ from: NOW - 2 * DAY, to: null, state: "working" }], marks: [], managerId: null, steps: [], moreSteps: 0, ...over,
});
const done = (id: number, over: Partial<TimelineRow> = {}) =>
  row(id, { state: "done", status: "done", closedAt: NOW - 5 * DAY, askedAt: NOW - 7 * DAY, pieces: [{ from: NOW - 6 * DAY, to: NOW - 5 * DAY, state: "working" }], ...over });

afterAll(() => setCurrentLang("en"));

const arrows = (bars: TimelineRow[], middles = new Map(bars.map((b, i) => [b.id, i * 36 + 18]))) => arrowsOf({ bars, now: NOW, from: FROM, unit: "day" }, middles);
const x = (days: number) => days * PX_PER_DAY.day;

describe("arrowsOf", () => {
  test("an elbow from the end of the awaited bar to the start of the waiting one; quiet once the awaited task is done", () => {
    const [a] = arrows([done(1), row(2, { waitsFor: [1] })]);
    expect(a).toMatchObject({ key: "1-2", quiet: true, line: `M ${x(5)} 18 H ${x(5) + 6} V 54 H ${x(8)}` });
  });

  test("still waiting is not quiet, and a line that has to run back does so just inside the waiting row", () => {
    const [a] = arrows([row(1), row(2, { waitsFor: [1], pieces: [] })]);
    expect(a).toMatchObject({ quiet: false, line: `M ${x(10)} 18 H ${x(10) + 6} V 38 H ${x(7) - 6} V 54 H ${x(7)}` });
  });

  test("only a line that has to run back is marked as one", () => {
    expect(arrows([row(1), row(2, { waitsFor: [1], pieces: [] })])[0]!.back).toBe(true);
    expect(arrows([done(1), row(2, { waitsFor: [1] })])[0]!.back).toBe(false);
  });

  test("nothing is drawn when either row is not on the chart", () => {
    const bars = [row(1), row(2, { waitsFor: [1, 99] })];
    expect(arrows(bars, new Map([[2, 18]]))).toEqual([]);
    expect(arrows(bars, new Map([[1, 18]]))).toEqual([]);
    expect(arrows(bars).map((a) => a.key)).toEqual(["1-2"]);
  });

  test("a loop is two lines", () => {
    expect(arrows([row(1, { waitsFor: [2] }), row(2, { waitsFor: [1] })]).map((a) => a.key)).toEqual(["2-1", "1-2"]);
  });
});

describe("GanttLines", () => {
  let restore: () => void;
  // The tiny page has no selectors or layout: rows are found by their attribute, and every line of the chart is 36 px in order.
  type Node = { childNodes: Node[]; parentNode: Node | null; getAttribute?: (k: string) => string | null; getAttributeNames?: () => string[] };
  const walk = (n: Node): Node[] => n.childNodes.flatMap((c) => [c, ...walk(c)]);
  const isLine = (n: Node) => !!(n as { attributes?: Map<string, string> }).attributes?.get("class")?.includes("h-9");
  let undo: () => void;
  beforeAll(() => {
    restore = installTinyDom();
    const proto = Object.getPrototypeOf(tinyBox()) as object;
    const before = Object.getOwnPropertyDescriptor(proto, "querySelectorAll")!;
    Object.defineProperties(proto, {
      querySelectorAll: { configurable: true, value(this: Node) { return walk(this).filter((n) => n.getAttribute?.("data-gantt-row") != null); } },
      offsetHeight: { configurable: true, get: () => 36 },
      offsetTop: {
        configurable: true,
        get(this: Node) {
          let top: Node = this;
          while (top.parentNode && !(top.getAttribute?.("class") === "relative")) top = top.parentNode;
          return walk(top).filter(isLine).indexOf(this) * 36;
        },
      },
    });
    undo = () => {
      Object.defineProperty(proto, "querySelectorAll", before);
      delete (proto as { offsetTop?: number }).offsetTop;
      delete (proto as { offsetHeight?: number }).offsetHeight;
    };
  });
  // React's last scheduled work still reads `window`, so it runs before the page goes away.
  afterAll(async () => { await Bun.sleep(20); undo(); restore(); });

  function mount() {
    const box = tinyBox();
    const root = createRoot(box);
    const draw = (rows: TimelineRow[], open: number[] = []) => {
      const props: GanttLinesProps = { rows, isOpen: (id) => open.includes(id), selected: null, now: NOW, from: FROM, unit: "day", hidePaths: true, onToggle: () => {} };
      flushSync(() => root.render(createElement(GanttLines, props)));
      return walk(box as unknown as Node).filter((n) => n.getAttribute?.("data-arrow"))
        .map((g) => [g.getAttribute!("data-arrow"), g.childNodes[0]!.getAttribute!("d")!.split(" ").slice(0, 3).join(" "), g.childNodes[0]!.getAttribute!("d")!.match(/V (\d+) H [\d.]+$/)![1]]);
    };
    return { draw, box, unmount: () => flushSync(() => root.unmount()) };
  }

  test("lines follow rows that open, close, arrive later and are filtered out, past the note lines between them", () => {
    const { draw, unmount } = mount();
    const step = { ...row(3, { waitsFor: [1] }) };
    const first = done(1);
    const second = row(2, { steps: [step] });
    const last = row(4, { waitsFor: [1] });
    // Closed: the step is not there. Row 4 is the third line.
    expect(draw([first, second, last])).toEqual([["1-4", `M ${x(5)} 18`, "90"]]);
    // Open: the step is the third line and row 4 the fourth.
    expect(draw([first, second, last], [2])).toEqual([["1-3", `M ${x(5)} 18`, "90"], ["1-4", `M ${x(5)} 18`, "126"]]);
    // Row 1's "No steps recorded." line stands between, so every row below moves down one.
    expect(draw([first, second, last], [1, 2])).toEqual([["1-3", `M ${x(5)} 18`, "126"], ["1-4", `M ${x(5)} 18`, "162"]]);
    expect(draw([second, last])).toEqual([]);
    expect(draw([second, last, first])).toEqual([["1-4", `M ${x(5)} 90`, "54"]]);
    unmount();
  });

  test("the hovered or keyboard-focused row's own lines stand out and the others fade", () => {
    type Heard = Record<string, (e: object) => void>;
    // The class under the element's, where the tiny page keeps its listeners' stubs.
    const proto = Object.getPrototypeOf(Object.getPrototypeOf(tinyBox())) as { addEventListener: unknown };
    const before = proto.addEventListener;
    proto.addEventListener = function (this: { heard?: Heard }, type: string, hear: (e: object) => void) { (this.heard ??= {})[type] = hear; };
    try {
      const { draw, box, unmount } = mount();
      draw([row(1), row(2, { waitsFor: [1] }), row(3), row(4, { waitsFor: [3] }), row(5)]);
      // The effect that listens runs after the draw.
      flushSync(() => {});
      const group = walk(box as unknown as Node).find((n) => n.getAttribute?.("class") === "relative") as Node & { heard: Heard };
      const at = (id: number, shown = true) => ({ target: { matches: () => shown, closest: () => ({ getAttribute: () => String(id) }) } });
      const marked = (name: string) => walk(box as unknown as Node).filter((n) => n.getAttribute?.(name) != null).map((n) => n.getAttribute!("data-arrow"));
      const after = (type: string, e: object = {}) => {
        flushSync(() => group.heard[type]!(e));
        return [marked("data-own"), marked("data-faded")];
      };

      expect(after("pointerover", at(1))).toEqual([["1-2"], ["3-4"]]);
      expect(after("pointerover", at(4))).toEqual([["3-4"], ["1-2"]]);
      expect(after("pointerover", at(5))).toEqual([[], []]);
      after("pointerleave");
      expect(after("focusin", at(2))).toEqual([["1-2"], ["3-4"]]);
      expect(after("focusout")).toEqual([[], []]);
      expect(after("focusin", at(2, false))).toEqual([[], []]);
      unmount();
    } finally {
      proto.addEventListener = before;
    }
  });

  test("without any waiting there is no layer at all", () => {
    const { draw, box, unmount } = mount();
    draw([row(1), row(2)]);
    expect(walk(box as unknown as Node).some((n) => n.getAttribute?.("data-gantt-arrows") != null)).toBe(false);
    unmount();
  });
});

describe("the layer", () => {
  test("catches no pointer, is hidden from readers and lies before the rows", () => {
    const html = renderToStaticMarkup(createElement(GanttLines, {
      rows: [row(1), row(2, { waitsFor: [1] })], isOpen: () => false, selected: null, now: NOW, from: FROM, unit: "day", hidePaths: true, onToggle: () => {},
    }));
    expect(html).toMatch(/<div class="relative" data-requests="1,2"><svg data-gantt-arrows="true" aria-hidden="true" class="pointer-events-none /);
    expect(html).not.toContain("z-(--z");
  });
});

describe("words", () => {
  const waiting = row(2, { waitsFor: [1, 5], waitingOn: [1, 5], steps: [row(3, { waitsFor: [1], waitingOn: [1] })] });
  const list = () => renderToStaticMarkup(createElement(TimelineDays, { rows: [waiting], ctx: { span: { from: FROM, to: NOW + DAY }, now: NOW, hidePaths: true } }));

  test("the spoken bar and the list per day say what is waited for, in both languages, without lines", () => {
    setCurrentLang("en");
    expect(barText("x", waiting)).toContain("Waits for T-1, T-5");
    expect(list()).toContain("Waits for T-1, T-5");
    expect(list()).not.toContain("<svg data-gantt-arrows");
    setCurrentLang("id");
    expect(barText("x", waiting)).toContain("Menunggu T-1, T-5");
    expect(list()).toContain("Menunggu T-1, T-5");
    expect(barText("x", row(1))).not.toContain("Menunggu");
    // Nothing waits any more, or the host does not say what still does: the relation alone is never put into words.
    expect(barText("x", row(2, { waitsFor: [1] }))).not.toContain("Menunggu");
  });
});

import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, layout, tinyBox } from "./tiny.dom.helpers.ts";
import { arrowsOf } from "../src/web/components/gantt.arrows.tsx";
import { GanttFrame } from "../src/web/components/gantt.frame.tsx";
import { GanttBar } from "../src/web/components/gantt.row.bar.tsx";
import { windowOf } from "../src/web/lib/gantt.scale.ts";
import { timeZone } from "../src/web/lib/requests.store.ts";
import type { TimelineBar } from "../src/tasks/timeline.types.ts";

// Found by looking at the timeline in a real browser (T-1406).

const NOW = Date.parse("2026-12-25T02:00:00Z"); // test-only
const DAY = 86_400_000;

type Node = { childNodes: Node[]; style?: Record<string, string>; scrollLeft?: number; getAttribute?: (k: string) => string | null };
const all = (n: Node, hit: (n: Node) => boolean): Node[] => [...(hit(n) ? [n] : []), ...(n.childNodes ?? []).flatMap((c) => all(c, hit))];

describe("timeline in a browser", () => {
  test("headings and grid still cover what is on screen after the chart gets wider (full screen)", async () => {
    const restore = installTinyDom();
    const width = layout.clientWidth;
    const resized: (() => void)[] = [];
    globalThis.ResizeObserver = class {
      constructor(run: () => void) { resized.push(run); }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    let box = 1126; // the chart at a 1440 window, with the sidebar
    layout.clientWidth = () => box;
    const host = tinyBox();
    const root = createRoot(host);
    try {
      flushSync(() => root.render(createElement(GanttFrame, {
        label: "Timeline", unit: "week", onUnit: () => {}, view: windowOf("week", null, NOW, timeZone()), at: null, now: NOW, hidePaths: true,
        onOpenAll: () => {}, onCloseAll: () => {}, children: null,
      })));
      await Bun.sleep(20);
      box = 1440; // full screen
      flushSync(() => resized.forEach((run) => run()));
      await Bun.sleep(20);

      const tree = host as unknown as Node;
      const left = all(tree, (n) => (n.scrollLeft ?? 0) > 0)[0]!.scrollLeft!;
      const bands = all(tree, (n) => n.getAttribute?.("data-band") != null).map((n) => Number.parseFloat(n.style!.left!));
      expect(bands.length).toBeGreaterThan(0);
      // A heading starts at or before the first pixel of the calendar that is on screen.
      expect(Math.min(...bands)).toBeLessThanOrEqual(left);
    } finally {
      root.unmount();
      await Bun.sleep(20);
      layout.clientWidth = width;
      restore();
    }
  });

  // Rows are 36 px with a 1 px line under each. The table's cells cover a row but not that line, so a link that runs
  // back along it shows through the table.
  test("a link that runs back stays off the line between two rows", () => {
    const bar = (id: number, askedAt: number, waitsFor?: number[]): TimelineBar => ({
      id, title: `t${id}`, state: "next", status: "todo", askedAt, closedAt: null, pieces: [], marks: [], ...(waitsFor ? { waitsFor } : {}),
    });
    const middles = new Map([[1, 18], [2, 54]]);
    const [arrow] = arrowsOf({ bars: [bar(1, NOW - 2 * DAY), bar(2, NOW - 3 * DAY, [1])], now: NOW, from: NOW - 30 * DAY, unit: "day" }, middles);
    // "M x y H out V turn H back V y2 H x2": the second V is absent when the line runs forward.
    const turn = Number(arrow!.line.match(/V (-?[\d.]+)/)![1]);
    for (const middle of middles.values()) expect(Math.abs(Math.abs(turn - middle) - 18)).toBeGreaterThanOrEqual(1.75);
  });

  test("a \"waits for\" line that runs back turns clear of the name, before a bar and before an unstarted thin line", () => {
    const from = NOW - 30 * DAY;
    const bar = (id: number, askedAt: number, over: Partial<TimelineBar> = {}): TimelineBar => ({
      id, title: `request ${id}`, state: "next", status: "todo", askedAt, closedAt: null, pieces: [], marks: [], ...over,
    });
    const unstarted = bar(2, NOW - 3 * DAY, { waitsFor: [1] });
    const started = bar(2, NOW - 3 * DAY, { waitsFor: [1], state: "working", status: "in_progress", pieces: [{ from: NOW - 3 * DAY, to: null, state: "working" }] });
    for (const waiting of [unstarted, started]) {
      const [arrow] = arrowsOf({ bars: [bar(1, NOW - 2 * DAY), waiting], now: NOW, from, unit: "day" }, new Map([[1, 18], [2, 54]]));
      // "M x1 y1 H out V turn H back V y2 H x2"
      const back = Number(arrow!.line.match(/V -?[\d.]+ H (-?[\d.]+)/)![1]);
      const html = renderToStaticMarkup(createElement(GanttBar, { bar: waiting, name: waiting.title, now: NOW, from, unit: "day" }));
      const [, left, width] = html.match(/style="left:([\d.]+)px;width:([\d.]+)px" class="absolute inset-y-0 flex items-center justify-end"/)!;
      // The stroke is 1.5 px wide; at least 4 px stay free between it and the name.
      expect(back - 0.75).toBeGreaterThanOrEqual(Number(left) + Number(width) + 4);
    }
  });
});

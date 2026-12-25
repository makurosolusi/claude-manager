import { afterAll, describe, expect, test } from "bun:test";
import { createElement, Profiler, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, tinyBox }from "./tiny.dom.helpers.ts";
import { GanttFrame } from "../src/web/components/gantt.frame.tsx";
import { StateHistory } from "../src/web/components/gantt.history.tsx";
import { MoreRows } from "../src/web/components/journey.timeline.view.tsx";
import { GanttGroupRow, GanttSeen, ganttSeen, GanttTask, type GanttTaskProps }from "../src/web/components/gantt.row.tsx";
import { PX_PER_DAY, windowOf } from "../src/web/lib/gantt.scale.ts";
import { TABLE_DEFAULT_PX } from "../src/web/lib/gantt.table.width.ts";
import { barText } from "../src/web/lib/journey.timeline.words.ts";
import { timeZone } from "../src/web/lib/requests.store.ts";
import type { TimelineRow } from "../src/tasks/timeline.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const FROM = NOW - 10 * DAY;
const row = (over: Partial<TimelineRow> = {}): TimelineRow => ({
  id: 7, title: "Build the chart", state: "working", status: "in_progress", askedAt: NOW - 3 * DAY, closedAt: null,
  pieces: [{ from: NOW - 3 * DAY, to: NOW - 2 * DAY, state: "waiting" }, { from: NOW - 2 * DAY, to: null, state: "working" }],
  marks: [], managerId: "m1", steps: [], moreSteps: 0, progress: { done: 2, total: 3 }, who: { role: "coder" }, ...over,
});
const draw = (over: Partial<GanttTaskProps> = {}) => renderToStaticMarkup(createElement(GanttTask, {
  row: row(), open: false, now: NOW, from: FROM, unit: "day", hidePaths: true, onToggle: () => {}, ...over,
}));
/** The `style` of the first element carrying `attribute`. */
const styleOf = (html: string, attribute: string) => new RegExp(`<span ${attribute}[^>]*?style="([^"]*)"`).exec(html)?.[1];

afterAll(() => setCurrentLang("en"));

describe("row", () => {
  test("shows the name, percent, split bar, who and an open end", () => {
    const html = draw();
    expect(html).toContain("T-7");
    expect(html).toMatch(/data-label="true"[^>]*>Build the chart</);
    expect(html).toContain(">66%</span>");
    expect(html).toContain('data-block="split"');
    expect(html).toContain('data-open="true"');
    expect(styleOf(html, "data-done")).toBe("width:66%");
    // Solid from the first working piece, two days of the day unit's pixels, with the waiting day as a line before it.
    expect(styleOf(html, 'data-block="split" data-open="true"')).toBe(`left:${8 * PX_PER_DAY.day}px;width:${2 * PX_PER_DAY.day}px`);
    expect(styleOf(html, "data-line")).toBe(`left:${7 * PX_PER_DAY.day}px;width:${PX_PER_DAY.day}px`);
    expect(html).toContain("Not finished");
    expect(html).toContain(">coder</span>");
  });

  test("without steps there is no number and no split", () => {
    const html = draw({ row: row({ progress: undefined }) });
    expect(html).toContain('data-block="solid"');
    expect(html).not.toContain("data-done");
    expect(html).not.toContain("%</span>");
  });

  test("a very short bar is still 8 px wide in a 24 px click area", () => {
    const askedAt = NOW - 2 * DAY;
    const html = draw({ row: row({ askedAt, closedAt: askedAt + 1000, state: "done", pieces: [{ from: askedAt, to: askedAt + 1000, state: "working" }] }) });
    expect(styleOf(html, 'data-block="split"')).toEndWith("width:8px");
    expect(styleOf(html, "data-hit")).toEndWith("width:24px");
    expect(html).not.toContain("data-open");
  });

  test("a closed bar with no recorded work is dashed and says so", () => {
    const html = draw({ row: row({ closedAt: NOW - DAY, state: "done", pieces: [] }) });
    expect(html).toContain('data-block="unrecorded"');
    expect(html).toContain("Start of work not recorded");
    expect(html).toContain('title="Not recorded"');
  });

  test("open work never started is only a line; with an unknown past it is not called so", () => {
    const waiting = draw({ row: row({ state: "waiting", pieces: [{ from: NOW - DAY, to: null, state: "waiting" }] }) });
    expect(waiting).not.toContain("data-block");
    expect(waiting).toContain("data-line");
    expect(waiting).toContain("Not started");
    const unknown = draw({ row: row({ pieces: [{ from: NOW - DAY, to: null, state: "unknown" }] }) });
    expect(unknown).not.toContain("Not started");
    expect(unknown).toContain('title="Not recorded"');
  });

  test("paths are masked everywhere, tooltips too", () => {
    const secret = "/Users/someone/client/hero.tsx";
    const step = { ...row(), id: 8, title: `Edit ${secret}` };
    const html = draw({ row: row({ title: `Fix ${secret}`, steps: [step] }), open: true })
      + renderToStaticMarkup(createElement(GanttGroupRow, { name: secret, hidePaths: true, open: true, onOpen: () => {} }));
    expect(html).toContain("…/hero.tsx");
    expect(html).not.toContain("someone");
  });

  test("steps are indented under their request, with the lines for what is not shown", () => {
    const step = { ...row(), id: 8, title: "A step", steps: [] };
    expect(draw({ row: row({ steps: [step] }) })).not.toContain("A step");
    const html = draw({ row: row({ steps: [step], moreSteps: 4 }), open: true });
    expect(html).toContain('data-gantt-row="8" data-step="true"');
    expect(html).toContain("4 more steps not shown");
    expect(draw({ open: true })).toContain("No steps recorded.");
  });

  test("speaks Indonesian", () => {
    setCurrentLang("id");
    const html = draw({ row: row({ state: "waiting", pieces: [] }) });
    expect(html).toContain("Belum mulai");
    expect(html).toContain("Belum selesai");
    setCurrentLang("en");
  });

  test("the spoken bar says percent and who", () => {
    expect(barText("A", row())).toStartWith("A. Working. 66% done. By coder. ");
  });

  test("who shows at the table's default width, and leaves before status does", () => {
    const at = (cell: string) => Number(new RegExp(`data-cell="${cell}"[^>]*class="[^"]*@min-\\[(\\d+)rem\\]`).exec(draw())![1]) * 16;
    // The container is the table without its 1 px border.
    expect(at("who")).toBeLessThanOrEqual(TABLE_DEFAULT_PX - 1);
    expect(at("who")).toBeGreaterThan(at("status"));
  });

  test("a row focused by the arrow keys stops below the sticky dates", () => {
    expect(draw()).toMatch(/data-gantt-name="true"[^>]*class="[^"]*\bscroll-mt-16\b/);
  });

  test("the words in the Start and End columns may wrap, so they are never cut", () => {
    const html = draw({ row: row({ closedAt: null }) });
    for (const cell of ["start", "end"]) expect(html).toMatch(new RegExp(`data-cell="${cell}"[^>]*><span class="[^"]*line-clamp-2[^"]*whitespace-normal`));
  });

  test("the state's word may wrap to two lines, so it is never cut", () => {
    const cell = /data-cell="status"[^>]*class="([^"]*)"/.exec(draw())![1]!;
    for (const part of ["line-clamp-2", "whitespace-normal"]) expect(cell).toContain(`[&amp;_[data-state]&gt;span]:${part}`);
  });

  test("500 rows render", () => {
    const html = Array.from({ length: 500 }, (_, i) => draw({ row: row({ id: i + 1 }) })).join("");
    expect(html.match(/data-gantt-row=/g)).toHaveLength(500);
  });
});

describe("frame", () => {
  const frame = (over: Partial<ComponentProps<typeof GanttFrame>> = {}) => renderToStaticMarkup(createElement(GanttFrame, {
    label: "Timeline", unit: "day", onUnit: () => {}, view: windowOf("day", null, NOW, timeZone()), at: null, now: NOW, hidePaths: true,
    onOpenAll: () => {}, onCloseAll: () => {}, children: null, ...over,
  }));

  test("the table column stays plain below the last row, under the rows and over the grid", () => {
    const html = frame({ children: createElement("p", null, "a row") });
    expect(html).toMatch(/data-gantt-column[^>]*><div class="sticky left-0 h-full w-\(--gantt-w\) bg-background"><\/div><\/div><div class="relative"><p>a row/);
    expect(html.indexOf("data-weekend")).toBeLessThan(html.indexOf("data-gantt-column"));
  });

  test("headings, units and buttons in both languages", () => {
    const en = frame();
    for (const word of ["No.", "Name", "Start", "End", "Status", "Who", "Hour", "Day", "Week", "Month", "Today", "Open all", "Close all"]) expect(en).toContain(`>${word}</`);
    expect(en).toContain("data-today");
    expect(en).toContain("data-weekend");
    setCurrentLang("id");
    const id = frame();
    for (const word of ["No.", "Nama", "Mulai", "Selesai", "Status", "Siapa", "Jam", "Hari", "Minggu", "Bulan", "Hari ini", "Buka semua", "Tutup semua"]) expect(id).toContain(`>${word}</`);
    setCurrentLang("en");
  });

  test("draws only a few screens of a long calendar", () => {
    const bands = frame().match(/data-band/g)!.length;
    expect(bands).toBeGreaterThan(5);
    expect(bands).toBeLessThan(70); // 60 days of window, drawn: at most a few screens of them
  });

  test("the docked pane names the line, masked, over its history", () => {
    const html = frame({ pane: { bar: row({ title: "Fix /Users/someone/a.ts" }), onClose: () => {} } });
    expect(html).toContain("data-gantt-pane");
    expect(html).toContain("T-7 Fix …/a.ts");
    expect(html).toContain('data-piece="waiting"');
    expect(html).not.toContain("someone");
  });
});

describe("edge arrows", () => {
  const seen = (from: number, to: number, shown: (ms: number) => void = () => {}) => {
    const store = ganttSeen(shown);
    store.set({ from: NOW + from * DAY, to: NOW + to * DAY });
    return store;
  };
  const task = (over: Partial<TimelineRow>) => createElement(GanttTask, { row: row(over), open: false, now: NOW, from: FROM, unit: "day", hidePaths: true, onToggle: () => {} });
  const within = (store: ReturnType<typeof ganttSeen>, over: Partial<TimelineRow> = {}) =>
    renderToStaticMarkup(createElement(GanttSeen.Provider, { value: store }, task(over)));

  test("a bar beyond an edge gets a named button there; one in view gets none", () => {
    expect(within(seen(-9, -5))).toContain('data-gantt-edge="right" aria-label="Go to the bar later: Build the chart"');
    expect(within(seen(1, 5), { closedAt: NOW - DAY })).toContain('data-gantt-edge="left" aria-label="Go to the bar earlier: Build the chart"');
    expect(within(seen(-4, 1))).not.toContain("data-gantt-edge");
    setCurrentLang("id");
    expect(within(seen(-9, -5))).toContain("Ke batang yang lebih akhir: Build the chart");
    setCurrentLang("en");
  });

  test("scrolling draws again only the line whose side changes, and the arrow goes to its bar", async () => {
    const restore = installTinyDom();
    const shown: number[] = [];
    const store = seen(-4, 1, (ms) => shown.push(ms));
    const drawn: string[] = [];
    const box = tinyBox();
    const root = createRoot(box);
    const line = (id: string, over: Partial<TimelineRow>) => createElement(Profiler, { id, onRender: () => drawn.push(id) }, task(over));
    flushSync(() => root.render(createElement(GanttSeen.Provider, { value: store },
      line("old", { id: 1, askedAt: NOW - 8 * DAY, closedAt: NOW - 6 * DAY }), line("new", { id: 2 }))));
    drawn.length = 0;
    flushSync(() => store.set({ from: NOW - 4.5 * DAY, to: NOW + DAY }));
    expect(drawn).toEqual([]);
    flushSync(() => store.set({ from: NOW - 9 * DAY, to: NOW - 5 * DAY }));
    expect(drawn).toEqual(["old", "new"]);
    drawn.length = 0;
    flushSync(() => store.set({ from: NOW - 4 * DAY, to: NOW + DAY }));
    expect(drawn).toEqual(["old", "new"]);
    type Node = { childNodes: Node[]; getAttribute?: (k: string) => string | null };
    const find = (n: Node): Node | undefined => (n.getAttribute?.("data-gantt-edge") === "left" ? n : n.childNodes.map(find).find(Boolean));
    const arrow = find(box as unknown as Node)!;
    const props = Object.entries(arrow).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { onClick: (e: object) => void };
    props.onClick({ currentTarget: { closest: () => null } });
    expect(shown).toEqual([NOW - 8 * DAY]);
    root.unmount();
    await Bun.sleep(20); // React's scheduler still looks at `window` once after the last unmount
    restore();
  });
});

describe("the table's width in a wide box", () => {
  type Node = { childNodes: Node[]; getAttribute?: (k: string) => string | null };
  const find = (n: Node): Node | undefined => (n.getAttribute?.("role") === "separator" ? n : n.childNodes.map(find).find(Boolean));

  test("follows the box until dragged; a dragged width wins; a double-click goes back to following", async () => {
    const restore = installTinyDom();
    const saved = new Map<string, string>();
    const realStorage = globalThis.localStorage;
    globalThis.localStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) } as Storage;
    const proto = Object.getPrototypeOf(tinyBox()) as object;
    const clientWidth = Object.getOwnPropertyDescriptor(proto, "clientWidth")!; // the tiny DOM's own, put back below
    Object.defineProperty(proto, "clientWidth", { get: () => 1200, configurable: true });
    const mount = async () => {
      const box = tinyBox();
      const root = createRoot(box);
      flushSync(() => root.render(createElement(GanttFrame, {
        label: "Timeline", unit: "day", onUnit: () => {}, view: windowOf("day", null, NOW, timeZone()), at: null, now: NOW, hidePaths: true,
        onOpenAll: () => {}, onCloseAll: () => {}, children: null,
      })));
      await Bun.sleep(20);
      const separator = () => find(box as unknown as Node)!;
      return { separator, width: () => separator().getAttribute!("aria-valuenow"), done: async () => { root.unmount(); await Bun.sleep(20); } };
    };
    try {
      const fresh = await mount();
      expect(fresh.width()).toBe("660");
      await fresh.done();
      saved.set("cm-gantt-table-width", "400");
      const dragged = await mount();
      expect(dragged.width()).toBe("400");
      const props = Object.entries(dragged.separator()).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { onDoubleClick: () => void };
      flushSync(() => props.onDoubleClick());
      expect(dragged.width()).toBe("660");
      expect(saved.size).toBe(0);
      await dragged.done();
    } finally {
      Object.defineProperty(proto, "clientWidth", clientWidth);
      globalThis.localStorage = realStorage;
      restore();
    }
  });
});

describe("full screen", () => {
  async function mount(supported: boolean) {
    const restore = installTinyDom();
    const page = Object.assign(document, { fullscreenEnabled: supported, fullscreenElement: null as Element | null,exitFullscreen: async () => change(null) });
    let changed = () => {};
    const change = (element: Element | null) =>{ page.fullscreenElement = element; flushSync(() => changed()); };
    page.addEventListener = ((type: string, run: () => void) => { if (type === "fullscreenchange") changed = run; }) as typeof document.addEventListener;
    Object.assign(document.documentElement, { requestFullscreen: async () => change(document.documentElement) });
    const box = tinyBox();
    const root = createRoot(box);
    flushSync(() => root.render(createElement(GanttFrame, {
      label: "Timeline", unit: "day", onUnit: () => {}, view: windowOf("day", null, NOW, timeZone()), at: null, now: NOW, hidePaths: true,
      onOpenAll: () => {}, onCloseAll: () => {}, children: null,
    })));
    await Bun.sleep(20);
    const done = async () => { root.unmount(); await Bun.sleep(20); restore(); };
    return { box, change, done, page };
  }
  type Node = { childNodes: Node[]; getAttribute?: (k: string) => string | null };
  const find = (n: Node, label: string): Node | undefined =>
    n.getAttribute?.("aria-label") === label ? n : n.childNodes.map((c) => find(c, label)).find(Boolean);
  const click = (node: Node) => (Object.entries(node).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { onClick: () => void }).onClick();
  const chart = (box: HTMLElement) => find(box as unknown as Node, "Timeline")!.getAttribute!("class")!;

  test("the button lays the chart over the full-screen page, and leaving by Escape puts it back", async () => {
    const m = await mount(true);
    click(find(m.box as unknown as Node, "Full screen")!);
    await Bun.sleep(20);
    expect(m.page.fullscreenElement).toBe(document.documentElement);
    expect(chart(m.box)).toContain("fixed inset-0");
    expect(find(m.box as unknown as Node, "Exit full screen")).toBeDefined();
    m.change(null); // the browser's own Escape
    expect(chart(m.box)).not.toContain("fixed");
    await m.done();
  });

  test("Esc closes the docked history, but in full screen it only leaves full screen", async () => {
    const restore = installTinyDom();
    const keys = new Set<(e: object) => void>();
    const page = Object.assign(document, { fullscreenElement: null as Element | null });
    const [add, remove] = [page.addEventListener, page.removeEventListener];
    page.addEventListener = ((type: string, run: (e: object) => void) => { if (type === "keydown") keys.add(run); }) as typeof document.addEventListener;
    page.removeEventListener = ((type: string, run: (e: object) => void) => { if (type === "keydown") keys.delete(run); }) as typeof document.removeEventListener;
    let closed = 0;
    const root = createRoot(tinyBox());
    const draw = (docked: boolean) => flushSync(() => root.render(createElement(GanttFrame, {
      label: "Timeline", unit: "day", onUnit: () => {}, view: windowOf("day", null, NOW, timeZone()), at: null, now: NOW, hidePaths: true,
      onOpenAll: () => {}, onCloseAll: () => {}, children: null, pane: docked ? { bar: row({}), onClose: () => { closed++; } } : undefined,
    })));
    const esc = (over: object = {}) => {
      const e = { key: "Escape", defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...over };
      for (const run of keys) run(e);
      return e.defaultPrevented;
    };
    try {
      draw(true);
      await Bun.sleep(20);
      page.fullscreenElement = document.documentElement;
      expect(esc()).toBe(false);
      expect(closed).toBe(0);
      page.fullscreenElement = null;
      expect(esc({ defaultPrevented: true })).toBe(true); // an Esc something else already used
      expect(closed).toBe(0);
      expect(esc()).toBe(true);
      expect(closed).toBe(1);
      draw(false);
      await Bun.sleep(20);
      expect(keys.size).toBe(0);
    } finally {
      root.unmount();
      await Bun.sleep(20);
      Object.assign(page, { addEventListener: add, removeEventListener: remove, fullscreenElement: null });
      restore();
    }
  });

  test("no button where the browser lacks full screen", async () => {
    const m = await mount(false);
    expect(find(m.box as unknown as Node, "Full screen")).toBeUndefined();
    await m.done();
  });
});

test("Show more loads once each time it comes into view, never by itself after a failure", async () => {
  const restore = installTinyDom();
  const real = globalThis.IntersectionObserver;
  let see = (_: boolean) => {};
  globalThis.IntersectionObserver = class {
    constructor(tell: (entries: { isIntersecting: boolean }[]) => void) { see = (isIntersecting) => tell([{ isIntersecting }]); }
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  let loads = 0;
  const root = createRoot(tinyBox());
  const show = (failed: boolean) => flushSync(() => root.render(createElement(MoreRows, { loading: false, failed, onMore: () => { loads++; } })));
  show(false);
  await Bun.sleep(20);
  see(true);
  see(true);
  expect(loads).toBe(1);
  see(false);
  see(true);
  expect(loads).toBe(2);
  show(true);
  see(false);
  see(true);
  expect(loads).toBe(2);
  root.unmount();
  await Bun.sleep(20);
  globalThis.IntersectionObserver = real;
  restore();
});

test("history lists the states and marks in words", () => {
  const html = renderToStaticMarkup(createElement(StateHistory, { now: NOW, bar: row({ marks: [{ at: NOW - DAY, kind: "decision" }] }) }));
  expect(html).toContain("Waiting for you");
  expect(html).toContain("Working");
  expect(html).toContain("Decision ");
});

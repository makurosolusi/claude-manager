import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { StateHistory } from "../src/web/components/gantt.history.tsx";
import { GanttTask } from "../src/web/components/gantt.row.tsx";
import { TimelineDays } from "../src/web/components/journey.timeline.days.tsx";
import { timeOf } from "../src/web/lib/journey.timeline.words.ts";
import { REQUEST_WORDS } from "../src/web/lib/requests.words.ts";
import { timeZone } from "../src/web/lib/requests.store.ts";
import { TIMELINE_DAYS_MAX, type TimelinePage, type TimelineRow } from "../src/tasks/timeline.types.ts";
import * as visible from "../src/web/lib/poll.visible.ts";
import { WINDOW_DAYS, windowOf } from "../src/web/lib/gantt.scale.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { JourneyTimeline, type JourneyTimelineProps } from "../src/web/components/journey.timeline.view.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { dayStart, daysIn, percent, spanOf, step, type JourneyRange } from "../src/web/lib/journey.timeline.scale.ts";
import { useGanttView, useTimeline, type TimelineRead } from "../src/web/lib/journey.timeline.client.ts";
import { installTinyDom, press, tinyBox }from "./tiny.dom.helpers.ts";

const HOUR = 3_600_000;
const NOW = Date.now();
const piece = (hoursAgo: number, to: number | null, state: TimelineRow["state"]) => ({ from: NOW - hoursAgo * HOUR, to: to === null ? null : NOW - to * HOUR, state });
const row = (id: number, over: Partial<TimelineRow> = {}): TimelineRow => ({
  id, title: `Request ${id}`, state: "working", status: "in_progress", askedAt: NOW - 2 * HOUR, closedAt: null,
  pieces: [piece(2, 1, "stuck"), piece(1, null, "working")], marks: [], managerId: "m1", steps: [], moreSteps: 0, ...over,
});
const page = (over: Partial<TimelinePage> = {}): TimelinePage => {
  const rows = over.rows ?? [row(1), row(2)];
  const counts = { open: rows.filter((r) => r.closedAt === null).length, done: rows.filter((r) => r.state === "done").length, cancelled: rows.filter((r) => r.state === "cancelled").length };
  return { place: { root: "/p", name: "p" }, rows, next: null, knownFrom: null, counts, ...over };
};

describe("scale", () => {
  const TZ = "Europe/Berlin"; // the clock jumps on 29 March 2026
  const at = Date.parse("2026-03-31T10:00:00Z");

  test("seven days across a clock change keep midnights and have one short day", () => {
    const span = spanOf({ scale: "day", at }, at, TZ);
    expect(new Date(span.from).toISOString()).toBe("2026-03-24T23:00:00.000Z");
    expect(new Date(span.to).toISOString()).toBe("2026-03-31T22:00:00.000Z");
    const days = daysIn(span, TZ);
    expect(days).toHaveLength(7);
    expect(days.map((d, i) => ((days[i + 1] ?? span.to) - d) / HOUR)).toEqual([24, 24, 24, 24, 23, 24, 24]);
    expect(percent(days[5]!, span)).toBeCloseTo((119 / 167) * 100, 5);
    expect(percent(span.from - HOUR, span)).toBe(0);
  });

  test("the list per day shows 1, 7 or 28 days by unit", () => {
    const long = (scale: "hour" | "day" | "week") => daysIn(spanOf({ scale, at }, at, TZ), TZ).length;
    expect([long("hour"), long("day"), long("week")]).toEqual([1, 7, 28]);
    const short = spanOf({ scale: "hour", at: Date.parse("2026-03-29T10:00:00Z") }, at, TZ);
    expect((short.to - short.from) / HOUR).toBe(23);
  });

  test.each(["America/Santiago", "America/Havana", "Asia/Beirut", "Europe/Berlin", "Asia/Makassar"])("every day of a year starts once and in order in %s", (tz) => {
    const date = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    let day = dayStart(Date.parse("2026-01-01T12:00:00Z"), tz);
    for (let i = 0; i < 365; i++) {
      const wanted = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
      // The first moment of the date: the one before it belongs to the day before.
      expect([date.format(day), date.format(day - 1) < wanted]).toEqual([wanted, true]);
      const next = dayStart(day, tz, 1);
      expect((next - day) / HOUR).toBeGreaterThanOrEqual(20);
      expect((next - day) / HOUR).toBeLessThanOrEqual(28);
      day = next;
    }
  });

  test("back and forward return to today, month is the calendar month", () => {
    const back = step({ scale: "day", at: null }, -1, at, TZ);
    expect(spanOf(back, at, TZ).to).toBe(spanOf({ scale: "day", at: null }, at, TZ).from);
    expect(step(back, 1, at, TZ)).toEqual({ scale: "day", at: null });
    const month = spanOf({ scale: "month", at }, at, TZ);
    expect(daysIn(month, TZ)).toHaveLength(31);
    expect(spanOf(step({ scale: "month", at: null }, -1, at, TZ), at, TZ).to).toBe(month.from);
  });
});

type Node = { childNodes: Node[]; getAttribute?: (k: string) => string | null; textContent: string };
type Props = { onClick?: () => void; onKeyDown?: (e: { key: string; preventDefault: () => void }) => void };
const all = (n: Node, hit: (n: Node) => boolean): Node[] => [...(hit(n) ? [n] : []), ...n.childNodes.flatMap((c) => all(c, hit))];
const byAttr = (box: HTMLElement, attr: string, value: (v: string) => boolean = () => true) => all(box as unknown as Node, (n) => { const v = n.getAttribute?.(attr); return typeof v === "string" && value(v); });
const propsOf = (n: Node): Props => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as Props;
const rowButtons = (box: HTMLElement) => byAttr(box, "aria-label", (v) => /^Request \d\./.test(v));

const realFetch = globalThis.fetch;
let restore = () => {};
let width = 900;
let focused: Node | null = null;
const proto = () => Object.getPrototypeOf(tinyBox()) as { focus?: () => void; getBoundingClientRect: () => { width: number } };
let realRect: () => { width: number };
beforeAll(() => {
  restore = installTinyDom();
  realRect = proto().getBoundingClientRect;
  proto().getBoundingClientRect = () => ({ width });
  proto().focus = function (this: Node) { focused = this; };
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still looks at `window` once after the last unmount
  delete proto().focus;
  proto().getBoundingClientRect = realRect;
  restore();
});
let root: Root | null = null;
afterEach(() => {
  root?.unmount();
  root = null;
  width = 900; focused = null;
  resetSession(); setCurrentLang("en"); globalThis.fetch = realFetch;
});

const settle = async () => { await Bun.sleep(20); flushSync(() => {}); };
/** Answers each timeline read from `pages` in turn, the last one again; "fail" is a lost connection. */
function serve(...pages: (TimelinePage | "fail")[]): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    if (url === "/api/session") return Response.json({ token: "tok" });
    asked.push(url);
    const next = pages.length > 1 ? pages.shift()! : pages[0]!;
    if (next === "fail") throw new TypeError("Failed to fetch");
    return Response.json(next);
  }) as unknown as typeof fetch;
  return asked;
}
async function mount(over: Partial<JourneyTimelineProps> = {}): Promise<HTMLElement> {
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(createElement(JourneyTimeline, { project: "/p", kind: "requests", range: { scale: "day", at: null }, onRange: () => {}, hidePaths: true, ...over })));
  await settle();
  return box;
}

/** One Gantt line with its steps open. */
const gantt = (over: Partial<TimelineRow>): string =>
  renderToStaticMarkup(createElement(GanttTask, { row: row(1, over), open: true, now: NOW, from: NOW - 100 * HOUR, unit: "day", hidePaths: true, onToggle: () => {} }));
const history = (over: Partial<TimelineRow>): string => renderToStaticMarkup(createElement(StateHistory, { bar: row(1, over), now: NOW }));
const tags = (html: string, attr: string): string[] => html.match(new RegExp(`<span ${attr}="[^>]*>`, "g")) ?? [];
const finished = (hoursAgo: number, over: Partial<TimelineRow> = {}): Partial<TimelineRow> =>
  ({ askedAt: NOW - 50 * HOUR, state: "done", status: "done", closedAt: NOW - hoursAgo * HOUR, pieces: [piece(50, hoursAgo, "working")], marks: [{ at: NOW - hoursAgo * HOUR, kind: "finished" }], ...over });

describe("gantt line and its history", () => {
  test("a line and each step say their state in words", () => {
    const html = gantt({ state: "waiting", steps: [row(9, { state: "stuck" })] });
    expect(tags(html, "data-state").map((t) => t.match(/data-state="(\w+)"/)![1])).toEqual(["waiting", "stuck"]);
    expect(html).toContain(">Waiting for you</span>");
    expect(html).toContain(">Stuck</span>");
  });

  test("a finished history ends in a check instead of the small mark; a dropped one says so", () => {
    const html = history(finished(10));
    expect(tags(html, "data-cap")).toHaveLength(1);
    expect(tags(html, "data-cap")[0]).toContain('data-cap="done" title="Finished ');
    expect(html.match(/title="Finished /g)).toHaveLength(1);
    expect(tags(history(finished(10, { state: "cancelled", marks: [] })), "data-cap")[0]).toContain('data-cap="cancelled" title="Dropped ');
    expect(tags(history({}), "data-cap")).toHaveLength(0);
  });

  test("a reopened earlier finish keeps its small mark", () => {
    const again = history(finished(10, { pieces: [piece(50, 40, "working"), piece(30, 10, "working")], marks: [{ at: NOW - 40 * HOUR, kind: "finished" }, { at: NOW - 10 * HOUR, kind: "finished" }] }));
    expect(again.match(/title="Finished /g)).toHaveLength(2);
  });

  test("a line in review says being checked, or that it is for him to check", () => {
    const line = (yourCheck?: boolean) => gantt({ state: "checking", status: "review", ...(yourCheck === undefined ? {} : { yourCheck }) });
    for (const theirs of [line(), line(false)]) expect(theirs).toContain(">Being checked</span>");
    expect(line(true)).toContain(">Finished, for you to check</span>");
  });
});

describe("the calendar's left edge", () => {
  const TZ = "Europe/Berlin";
  function calendar(first: JourneyRange) {
    let read!: ReturnType<typeof useGanttView>;
    function Probe({ range }: { range: JourneyRange }) { read = useGanttView(range, NOW, TZ); return null; }
    root = createRoot(tinyBox());
    const show = (range: JourneyRange) => flushSync(() => root!.render(createElement(Probe, { range })));
    show(first);
    return { show, read: () => read, older: (oldest: number) => flushSync(() => read.older(oldest)) };
  }

  test("grows by one window each time, and not past the oldest moment known of", () => {
    const c = calendar({ scale: "day", at: null });
    const { from, to } = c.read().view;
    c.older(from);
    expect(c.read().view.from).toBe(from);
    c.older(from - HOUR);
    expect(c.read().view).toEqual({ from: dayStart(from, TZ, -WINDOW_DAYS.day), to });
    c.older(from - HOUR);
    expect(c.read().view.from).toBe(dayStart(from, TZ, -WINDOW_DAYS.day));
  });

  test("stops at the host's longest range", () => {
    const c = calendar({ scale: "month", at: null });
    const floor = dayStart(c.read().view.to, TZ, 1 - TIMELINE_DAYS_MAX);
    for (let i = 0; i < 3; i++) c.older(0);
    expect(c.read().view.from).toBe(floor);
  });

  test("another unit starts again at its own window", () => {
    const c = calendar({ scale: "day", at: null });
    c.older(0);
    c.show({ scale: "week", at: null });
    expect(c.read().view).toEqual(windowOf("week", null, NOW, TZ));
    c.show({ scale: "day", at: null });
    expect(c.read().view).toEqual(windowOf("day", null, NOW, TZ));
  });
});

describe("view", () => {
  const names = (box: HTMLElement) => byAttr(box, "data-gantt-name");
  const lines = (box: HTMLElement) => byAttr(box, "data-gantt-row").map((n) => Number(n.getAttribute!("data-gantt-row")));
  const panes = (box: HTMLElement) => byAttr(box, "data-gantt-pane");
  const click = async (node: Node) => { propsOf(node).onClick!(); await settle(); };
  const stepped = () => row(1, { steps: [row(9, { title: "A small step", state: "stuck" })], moreSteps: 2 });

  test("a pressed line opens the pane with its history and details, a step with its history only", async () => {
    serve(page({ rows: [stepped(), row(2)] }));
    const box = await mount({ renderDetails: (r) => createElement("p", null, `Details of ${r.id}`) });
    expect(panes(box)).toHaveLength(0);
    await click(names(box)[0]!);
    expect(panes(box)[0]!.textContent).toContain("T-1 Request 1");
    expect(panes(box)[0]!.textContent).toContain("Details of 1");
    await click(byAttr(box, "aria-label", (v) => v === "Steps: Request 1")[0]!);
    await click(names(box)[1]!);
    expect(panes(box)[0]!.textContent).toContain("T-9 A small step");
    expect(panes(box)[0]!.textContent).toContain("Stuck");
    expect(panes(box)[0]!.textContent).not.toContain("Details of");
    await click(names(box)[1]!);
    expect(panes(box)).toHaveLength(0);
  });

  test("a poll keeps the picked line and the opened steps", async () => {
    let tick!: () => void;
    const spy = spyOn(visible, "startVisiblePoll").mockImplementation((fn: () => unknown) => { tick = () => void fn(); return () => {}; });
    try {
      const asked = serve(page({ rows: [stepped()] }), page({ rows: [stepped(), row(2)] }));
      const box = await mount({ renderDetails: () => null });
      await click(byAttr(box, "aria-label", (v) => v === "Steps: Request 1")[0]!);
      await click(names(box)[1]!);
      tick();
      await settle();
      expect(asked).toHaveLength(2);
      expect(lines(box)).toEqual([1, 9, 2]);
      expect(panes(box)[0]!.textContent).toContain("T-9 A small step");
    } finally {
      spy.mockRestore();
    }
  });

  test("Open all shows every line's steps, rows read later too; Close all hides them", async () => {
    serve(page({ rows: [stepped()], next: "c2" }), page({ rows: [row(3, { steps: [row(8)] })] }));
    const box = await mount();
    press(box, "Open all");
    await settle();
    press(box, "Show more");
    await settle();
    expect(lines(box)).toEqual([1, 9, 3, 8]);
    press(box, "Close all");
    await settle();
    expect(lines(box)).toEqual([1, 3]);
  });

  test("a narrow list says the state now, and a closing the history lacks, once", async () => {
    width = 390;
    // All of it on one day, whatever the time of the run: rows that cross midnight are listed under two days.
    const noon = dayStart(NOW, timeZone(), -1) + 12 * HOUR;
    const closed: Partial<TimelineRow> = { state: "done", status: "done", askedAt: noon - HOUR, closedAt: noon + HOUR, pieces: [{ from: noon - HOUR, to: noon, state: "working" }] };
    serve(page({ rows: [row(1, closed), row(2, { ...closed, marks: [{ at: noon + HOUR, kind: "finished" }] })] }));
    const box = await mount();
    expect(byAttr(box, "data-state", (v) => v === "done")).toHaveLength(2);
    expect(box.textContent.split("Finished").length - 1).toBe(2);
  });

  test("a bar that began earlier shows its date; rows say their pieces in words; the legend names only drawn states", async () => {
    const asked = NOW - 30 * 24 * HOUR;
    serve(page({ rows: [row(1, { askedAt: asked, pieces: [{ from: asked, to: null, state: "unknown" }] })], knownFrom: asked }));
    const box = await mount();
    const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(asked);
    expect(box.textContent).toContain(date);
    const name = rowButtons(box)[0]!.getAttribute!("aria-label")!;
    expect(name).toContain(`Not recorded from ${date}`);
    expect(byAttr(box, "aria-label", (v) => v === "Colours and icons")[0]!.textContent).toBe("Not recordedWorking");
    expect(box.textContent).toContain(`History exists since ${date}.`);
    expect(byAttr(box, "data-today").length).toBe(1);
  });

  test("the moment told after scrolling uses what is current when scrolling has settled, not at the scroll", async () => {
    serve(page());
    const told: string[] = [];
    const show = (name: string) => flushSync(() => root!.render(createElement(JourneyTimeline, { project: "/p", kind: "requests", range: { scale: "day", at: null }, onRange: () => told.push(name), hidePaths: true })));
    const box = await mount({ onRange: () => told.push("before") });
    const scroller = all(box as unknown as Node, (n) => !!(Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { onScroll?: () => void } | undefined)?.onScroll)[0]!;
    (propsOf(scroller) as { onScroll: () => void }).onScroll();
    show("after");
    await Bun.sleep(600);
    expect(told).toEqual(["after"]);
  });

  test("the open line is told as it is read, on every poll", async () => {
    let tick!: () => void;
    const spy = spyOn(visible, "startVisiblePoll").mockImplementation((fn: () => unknown) => { tick = () => void fn(); return () => {}; });
    try {
      serve(page({ rows: [stepped()] }), page({ rows: [row(1, { steps: [row(9, { state: "done", closedAt: NOW })] })] }));
      const seen: [number, string][] = [];
      await mount({ openId: 9, onBar: (bar) => seen.push([bar.id, bar.state]) });
      tick();
      await settle();
      expect(seen).toEqual([[9, "stuck"], [9, "done"]]);
    } finally {
      spy.mockRestore();
    }
  });

  test("Up and Down move between rows, Right and Left open and close the steps, which show only then", async () => {
    serve(page({ rows: [stepped(), row(2)] }));
    const box = await mount();
    /** The tiny page has no selectors: the chart's two look-ups are answered here. */
    const searchable = () => names(box).forEach((n) => Object.assign(n, {
      closest: (selector: string) => (selector === "[data-gantt-rows]" ? { querySelectorAll: () => names(box) } : { querySelector: () => names(box)[0] }),
    }));
    const arrow = async (node: Node, name: string) => {
      searchable();
      propsOf(node).onKeyDown!({ key: name, preventDefault: () => {}, currentTarget: node } as never);
      await settle();
    };
    const [first, second] = names(box);
    await arrow(first!, "ArrowDown");
    expect(focused).toBe(second!);
    await arrow(second!, "ArrowUp");
    expect(focused).toBe(first!);
    expect(box.textContent).not.toContain("A small step");
    await arrow(first!, "ArrowRight");
    expect(box.textContent).toContain("A small step");
    expect(box.textContent).toContain("2 more steps not shown");
    focused = null;
    await arrow(names(box)[1]!, "ArrowLeft");
    expect(focused as Node | null).toBe(names(box)[0]!);
    expect(box.textContent).not.toContain("A small step");
  });

  test("with onOpen a press hands over the line or the step, there is no pane, and the arrow opens the steps", async () => {
    serve(page({ rows: [stepped()] }));
    const opened: number[] = [];
    const box = await mount({ onOpen: (r) => opened.push(r.id), renderDetails: () => null });
    const main = rowButtons(box)[0]!;
    await click(main);
    expect(main.getAttribute!("aria-expanded")).toBeFalsy();
    expect(box.textContent).not.toContain("A small step");
    await click(byAttr(box, "aria-label", (v) => v === "Steps: Request 1")[0]!);
    await click(names(box)[1]!);
    expect(opened).toEqual([1, 9]);
    expect(panes(box)).toHaveLength(0);
  });

  test("a narrow box lists the changes per day instead of bars, and keeps unfinished rows without a change", async () => {
    width = 390;
    const old = NOW - 40 * 24 * HOUR;
    serve(page({ rows: [row(1), row(2, { askedAt: old, pieces: [{ from: old, to: null, state: "waiting" }] })] }));
    const box = await mount();
    expect(byAttr(box, "data-timeline", (v) => v === "days")).toHaveLength(1);
    expect(byAttr(box, "data-gantt-row")).toHaveLength(0);
    expect(box.textContent).toContain("Stuck");
    expect(box.textContent).toContain("Nothing changed in this range");
    expect(box.textContent).toContain("Request 2");
  });

  test("a busy day shows 4 lines, what matters among them; the rest opens in place and stays open over a new read", async () => {
    const day = Date.parse("2026-03-10T00:00:00Z");
    const at = (minute: number) => day + (6 * 60 + minute) * 60_000;
    const busy = (): TimelineRow => row(1, {
      askedAt: at(0), marks: [{ at: at(5), kind: "sent_back" }],
      pieces: Array.from({ length: 8 }, (_, i) => ({ from: at(10 + i), to: i === 7 ? null : at(11 + i), state: i % 2 ? ("paused" as const) : ("working" as const) })),
    });
    setCurrentLang("id");
    const box = tinyBox();
    root = createRoot(box);
    const ctx = { span: spanOf({ scale: "week", at: day }, day, timeZone()), now: at(60), hidePaths: true };
    const draw = () => flushSync(() => root!.render(createElement(TimelineDays, { rows: [busy()], ctx })));
    const times = (): string[] => [...(box.textContent.match(/\d\d[:.]\d\d/g) ?? [])];
    const clock = (minute: number) => timeOf(at(minute));
    const toggle = () => byAttr(box, "aria-label", (v) => v.endsWith(": Request 1") && !v.startsWith("Langkah"))[0]!;
    draw();
    expect(clock(0)).toMatch(/^\d\d:\d\d$/);
    expect(times()).toEqual([0, 5, 16, 17].map(clock));
    expect(toggle().getAttribute!("aria-label")).toBe("6 perubahan lain: Request 1");
    expect(toggle().getAttribute!("aria-expanded")).toBe("false");
    expect(toggle().getAttribute!("class")).toContain("h-11");
    flushSync(() => propsOf(toggle()).onClick!());
    draw();
    expect(times()).toEqual([0, 5, 10, 11, 12, 13, 14, 15, 16, 17].map(clock));
    expect(toggle().getAttribute!("aria-label")).toBe("Tampilkan lebih sedikit: Request 1");
    expect(toggle().getAttribute!("aria-expanded")).toBe("true");
    flushSync(() => propsOf(toggle()).onClick!());
    expect(times()).toHaveLength(4);
  });

  test("a card says the status once: in the line that brought it, or on its own when nothing did", () => {
    const day = Date.parse("2026-03-10T00:00:00Z");
    const at = (minute: number) => day + (6 * 60 + minute) * 60_000;
    const ctx = { span: spanOf({ scale: "week", at: day }, day, timeZone()), now: at(60), hidePaths: true };
    const card = (over: Partial<TimelineRow>) => renderToStaticMarkup(createElement(TimelineDays, { rows: [row(1, { askedAt: at(0), ...over })], ctx }));
    const times = (html: string, word: string) => html.split(`>${word}<`).length - 1;
    const open = card({ state: "stuck", pieces: [{ from: at(1), to: null, state: "stuck" }] });
    expect(times(open, "Stuck")).toBe(1);
    expect(open).toMatch(new RegExp(`${timeOf(at(1))}</span><span data-state="stuck"[^>]*><svg`));
    // In Indonesian the state and the closing are the same word.
    setCurrentLang("id");
    const done = card({ state: "done", closedAt: at(5), marks: [{ at: at(5), kind: "finished" }], pieces: [{ from: at(1), to: at(5), state: "working" }] });
    expect(times(done, "Selesai")).toBe(1);
    setCurrentLang("en");
    const quiet = card({ state: "waiting", askedAt: day - 40 * 24 * HOUR, pieces: [{ from: day - 40 * 24 * HOUR, to: null, state: "waiting" }] });
    expect(quiet.match(/data-state="waiting"/g)).toHaveLength(1);
  });

  test("the list says the order its rows stand in: the unchanged first, then by day, newest first", () => {
    const day = Date.parse("2026-03-10T12:00:00Z");
    const ago = (days: number) => day - days * 24 * HOUR;
    const made = (id: number, days: number) => row(id, { askedAt: ago(days), pieces: [{ from: ago(days), to: null, state: "working" }] });
    const ctx = { span: spanOf({ scale: "week", at: day }, day, timeZone()), now: day, hidePaths: true };
    const html = renderToStaticMarkup(createElement(TimelineDays, { rows: [made(1, 3), made(2, 1), made(3, 40)], ctx }));
    expect(html).toContain('data-requests="3,2,1"');
  });

  test("more than 4 lines that matter all show", () => {
    const day = Date.parse("2026-03-10T00:00:00Z");
    const at = (minute: number) => day + (6 * 60 + minute) * 60_000;
    const marks = [1, 2, 3, 4].map((m) => ({ at: at(m), kind: "decision" as const }));
    const box = tinyBox();
    root = createRoot(box);
    const ctx = { span: spanOf({ scale: "week", at: day }, day, timeZone()), now: at(60), hidePaths: true };
    flushSync(() => root!.render(createElement(TimelineDays, { rows: [row(1, { askedAt: at(0), marks, pieces: [{ from: at(9), to: null, state: "working" }] })], ctx })));
    expect(box.textContent.match(/\d\d:\d\d/g)).toHaveLength(5);
    expect(box.textContent).toContain("1 more change");
  });

  test("a failed read is an error with Retry, in Indonesian too, and Retry reads again", async () => {
    setCurrentLang("id");
    serve("fail", page({ rows: [] }));
    const box = await mount();
    expect(box.textContent).toContain("Timeline tidak bisa dimuat.");
    expect(box.textContent).not.toContain("Tidak ada kejadian");
    press(box, "Coba lagi");
    await settle();
    expect(box.textContent).toContain("Tidak ada kejadian pada rentang ini.");
    expect(box.textContent).toContain("Persetujuan dan kegagalan chat yang sudah lewat tidak tercatat.");
    expect(box.textContent).toContain("Minggu");
  });

  /** The hook alone, over answers by "state:cursor" that a test may change between polls. */
  async function hook(answers: Record<string, TimelinePage | "fail">, state?: "done") {
    const asked: string[] = [];
    const held: { gate: Promise<void> | null } = { gate: null };
    globalThis.fetch = (async (url: string) => {
      if (url === "/api/session") return Response.json({ token: "tok" });
      const q = new URL(url, "http://x").searchParams;
      const key = `${q.get("state") ?? ""}:${q.get("cursor") ?? ""}`;
      asked.push(key);
      const answer = answers[key]!;
      await held.gate;
      return answer === "fail" ? Response.json({ error: "boom" }, { status: 500 }) : Response.json(answer);
    }) as unknown as typeof fetch;
    let read!: TimelineRead;
    const span = { from: 0, to: NOW };
    function Probe() { read = useTimeline("/p", "tasks", span, false, state); return null; }
    root = createRoot(tinyBox());
    flushSync(() => root!.render(createElement(Probe)));
    await settle();
    const ids = () => read.page?.rows.map((r) => r.id);
    return { asked, held, ids, read: () => read };
  }

  test("a poll reads the further pages again, so a row pushed off page one stays", async () => {
    const answers: Record<string, TimelinePage | "fail"> = { ":": page({ rows: [row(3), row(2)], next: "c2" }), ":c2": page({ rows: [row(1)] }) };
    const h = await hook(answers);
    await h.read().more();
    await settle();
    expect(h.ids()).toEqual([3, 2, 1]);
    answers[":"] = page({ rows: [row(4), row(3)], next: "c3" });
    answers[":c3"] = page({ rows: [row(2), row(1)] });
    await h.read().reload();
    await settle();
    expect(h.ids()).toEqual([4, 3, 2, 1]);
    answers[":"] = page({ rows: [row(5), row(4)], next: "c4" });
    answers[":c4"] = "fail";
    await h.read().reload();
    await settle();
    expect(h.ids()).toEqual([4, 3, 2, 1]);
    expect(h.read().fail).not.toBeNull();
  });

  test("Show more during a poll neither loses nor doubles rows", async () => {
    const answers: Record<string, TimelinePage | "fail"> = { ":": page({ rows: [row(5), row(4)], next: "c4" }), ":c4": page({ rows: [row(3), row(2)], next: "c2" }), ":c2": page({ rows: [row(1)] }) };
    const h = await hook(answers);
    await h.read().more();
    await settle();
    let open!: () => void;
    h.held.gate = new Promise<void>((done) => { open = done; });
    const poll = h.read().reload();
    const more = h.read().more();
    await Bun.sleep(5);
    open();
    await Promise.all([poll, more]);
    await settle();
    expect(h.ids()).toEqual([5, 4, 3, 2, 1]);
    expect(h.read().page!.next).toBeNull();
  });

  test("growing the range keeps the rows on screen until the new ones land", async () => {
    const answers: Record<string, TimelinePage | "fail"> = { ":": page({ rows: [row(2)] }) };
    let open = () => {};
    let gate = Promise.resolve();
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      if (url === "/api/session") return Response.json({ token: "tok" });
      asked.push(url);
      await gate;
      return Response.json(answers[":"]);
    }) as unknown as typeof fetch;
    let read!: TimelineRead;
    function Probe({ from }: { from: number }) { read = useTimeline("/p", "tasks", { from, to: NOW }, false); return null; }
    root = createRoot(tinyBox());
    flushSync(() => root!.render(createElement(Probe, { from: NOW - HOUR })));
    await settle();
    gate = new Promise<void>((done) => { open = done; });
    answers[":"] = page({ rows: [row(2), row(1)] });
    flushSync(() => root!.render(createElement(Probe, { from: NOW - 2 * HOUR })));
    await Bun.sleep(5);
    expect(asked).toHaveLength(2);
    expect(read.page!.rows.map((r) => r.id)).toEqual([2]);
    open();
    await settle();
    expect(read.page!.rows.map((r) => r.id)).toEqual([2, 1]);
  });

  test("with a state picked, every poll reads the rows without a state too", async () => {
    const answers: Record<string, TimelinePage | "fail"> = { "done:": page({ rows: [] }), ":": page({ rows: [row(1)] }) };
    const h = await hook(answers, "done");
    answers[":"] = page({ rows: [row(1), row(2)] });
    await h.read().reload();
    await settle();
    expect(h.read().unfiltered.map((r) => r.id)).toEqual([1, 2]);
  });

  test.each(["en", "id"] as const)("done rows and steps say and show whether they were double-checked (%s)", (lang) => {
    setCurrentLang(lang);
    const words = REQUEST_WORDS();
    const done = (id: number, over: Partial<TimelineRow>) => row(id, { state: "done", status: "done", closedAt: NOW, pieces: [], ...over });
    for (const [over, word] of [[{ unverified: true as const }, words.unchecked], [{ checked: true as const }, words.checked]] as const) {
      const html = gantt({ ...done(1, over), steps: [done(2, over)] });
      // Shown and spoken, for the row and for its step.
      expect(html.split(`>${word}</span>`)).toHaveLength(3);
      expect(html).toContain(`aria-label="Request 1. ${word}`);
      expect(html).toContain(`aria-label="Request 2. ${word}`);
    }
  });

  test("Show more reads the next page and goes when none is left", async () => {
    const asked = serve(page({ rows: [row(1)], next: "c2" }), page({ rows: [row(1), row(3)] }));
    const box = await mount();
    press(box, "Show more");
    await settle();
    expect(asked[1]).toContain("cursor=c2");
    expect(rowButtons(box)).toHaveLength(2);
    expect(box.textContent).not.toContain("Show more");
  });
});

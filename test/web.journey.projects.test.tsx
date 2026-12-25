import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { TimelineProject } from "../src/tasks/timeline.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { JourneyProjects, type JourneyProjectsProps } from "../src/web/components/journey.timeline.projects.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

const project = (n: number, over: Partial<TimelineProject> = {}): TimelineProject => ({ place: { root: `/p${n}`, name: `Project ${n}` }, asked: 3, finished: 2, open: 1, ...over });
const SEVEN = [project(0, { asked: 0, finished: 0, open: 0 }), ...[1, 2, 3, 4, 5, 6].map((n) => project(n))];

type Node = { childNodes: Node[]; getAttribute?: (k: string) => string | null; textContent: string };
const all = (n: Node, hit: (n: Node) => boolean): Node[] => [...(hit(n) ? [n] : []), ...n.childNodes.flatMap((c) => all(c, hit))];
/** A project's group line in the chart, or its section header in a narrow box. */
const toggles = (box: HTMLElement) => all(box as unknown as Node, (n) => !!n.getAttribute?.("aria-expanded") && n.textContent.startsWith("Project "));
const openNames = (box: HTMLElement) => toggles(box).filter((n) => n.getAttribute!("aria-expanded") === "true").map((n) => n.textContent.match(/^Project \d/)![0]);
const click = (n: Node) => (Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { onClick: () => void }).onClick();

const realFetch = globalThis.fetch;
let restore = () => {};
const proto = () => Object.getPrototypeOf(tinyBox()) as { getBoundingClientRect: () => { width: number } };
let realRect: () => { width: number };
let width = 900;
beforeAll(() => {
  restore = installTinyDom();
  realRect = proto().getBoundingClientRect;
  proto().getBoundingClientRect = () => ({ width });
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still looks at `window` once after the last unmount
  proto().getBoundingClientRect = realRect;
  restore();
});
let root: Root | null = null;
afterEach(() => {
  root?.unmount();
  root = null;
  resetSession(); setCurrentLang("en"); globalThis.fetch = realFetch;
});

const settle = async () => { await Bun.sleep(20); flushSync(() => {}); };
/** Answers each read of the project list from `lists` in turn, the last one again; "fail" is a lost connection. Returns the timelines read. */
function serve(...lists: (TimelineProject[] | "fail")[]): string[] {
  const timelines: string[] = [];
  globalThis.fetch = (async (url: string) => {
    if (url === "/api/session") return Response.json({ token: "tok" });
    const asked = new URL(url, "http://x");
    if (!asked.pathname.endsWith("/projects")) {
      timelines.push(asked.searchParams.get("project")!);
      return Response.json({ place: { root: "/p", name: "p" }, rows: [], next: null, knownFrom: null });
    }
    const next = lists.length > 1 ? lists.shift()! : lists[0]!;
    if (next === "fail") throw new TypeError("Failed to fetch");
    return Response.json({ projects: next });
  }) as unknown as typeof fetch;
  return timelines;
}
async function render(over: Partial<JourneyProjectsProps> = {}): Promise<void> {
  flushSync(() => root!.render(createElement(JourneyProjects, { kind: "requests", range: { scale: "week", at: null }, onRange: () => {}, hidePaths: true, ...over })));
  await settle();
}
async function mount(over: Partial<JourneyProjectsProps> = {}): Promise<HTMLElement> {
  const box = tinyBox();
  root = createRoot(box);
  await render(over);
  return box;
}

describe.each([900, 390])("all projects at %i px", (px) => {
  beforeAll(() => { width = px; });
  test("each project says its counts, in both languages and by kind, with a link when there is one", async () => {
    serve([project(1)]);
    const box = await mount({ projectHref: (p) => `#/p${p.root}` });
    expect(box.textContent).toContain("Asked 3 · Finished 2 · Still open 1");
    expect(box.textContent).toContain("Open project");
    setCurrentLang("id");
    await render();
    expect(box.textContent).toContain("Diminta 3 · Selesai 2 · Belum selesai 1");
    expect(box.textContent).not.toContain("Buka proyek");
    await render({ kind: "tasks" });
    expect(box.textContent).toContain("Dibuat 3 · Selesai 2 · Belum selesai 1");
  });

  test("the first five with activity start open; only open ones are read; one control row", async () => {
    const timelines = serve(SEVEN);
    const box = await mount();
    expect(openNames(box)).toEqual(["Project 1", "Project 2", "Project 3", "Project 4", "Project 5"]);
    expect(timelines.sort()).toEqual(["/p1", "/p2", "/p3", "/p4", "/p5"]);
    expect(all(box as unknown as Node, (n) => n.getAttribute?.("aria-label") === "Time scale")).toHaveLength(1);
  });

  test("the owner's opening and closing stays after a new read, in a new order", async () => {
    serve(SEVEN, [...SEVEN].reverse());
    const box = await mount();
    click(toggles(box)[1]!); // closes Project 1
    click(toggles(box)[6]!); // opens Project 6
    await settle();
    await render({ range: { scale: "month", at: null } });
    expect(openNames(box).sort()).toEqual(["Project 2", "Project 3", "Project 4", "Project 5", "Project 6"]);
  });

  test("a failed read offers Retry and never claims nothing happened; then an empty answer says so", async () => {
    serve("fail", []);
    const box = await mount();
    expect(box.textContent).toContain("Couldn't load the timeline.");
    expect(box.textContent).not.toContain("Nothing happened");
    press(box, "Try again");
    await settle();
    expect(box.textContent).toContain("Nothing happened here in this range.");
    expect(box.textContent).not.toContain("Couldn't load");
  });
});

/** The reads of the project list and of one timeline, over a project whose history began at `knownFrom`. */
function history(knownFrom: number): string[] {
  const froms: string[] = [];
  globalThis.fetch = (async (url: string) => {
    if (url === "/api/session") return Response.json({ token: "tok" });
    const asked = new URL(url, "http://x");
    if (!asked.pathname.endsWith("/projects")) return Response.json({ place: { root: "/p1", name: "p" }, rows: [], next: null, knownFrom });
    froms.push(asked.searchParams.get("from")!);
    return Response.json({ projects: [project(1)] });
  }) as unknown as typeof fetch;
  return froms;
}

test("the wide chart says since when each open project's history exists", async () => {
  width = 900;
  history(Date.parse("2026-03-10T12:00:00Z"));
  const box = await mount();
  expect(box.textContent).toContain("History exists since 10 Mar.");
});

test("with every project closed, scrolling to the left edge still reads older dates", async () => {
  width = 900;
  const froms = history(Date.now());
  const box = await mount();
  press(box, "Close all");
  await settle();
  const before = froms.length;
  const props = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { onScroll?: () => void } | undefined;
  props(all(box as unknown as Node, (n) => !!props(n)?.onScroll)[0]!)!.onScroll!();
  await settle();
  expect(froms.length).toBeGreaterThan(before);
  expect(Number(froms.at(-1))).toBeLessThan(Number(froms[0]));
});

test("Open all and Close all reach every project and every request's steps", async () => {
  width = 900;
  const step = { id: 9, title: "A small step", state: "working", status: "todo", askedAt: 1, closedAt: null, pieces: [], marks: [], managerId: null };
  globalThis.fetch = (async (url: string) => {
    if (url === "/api/session") return Response.json({ token: "tok" });
    const asked = new URL(url, "http://x");
    if (asked.pathname.endsWith("/projects")) return Response.json({ projects: SEVEN });
    const id = Number(asked.searchParams.get("project")!.slice(2)) + 100;
    return Response.json({ place: { root: "/p", name: "p" }, rows: [{ ...step, id, title: `Row ${id}`, steps: [{ ...step, id: id + 100 }], moreSteps: 0 }], next: null, knownFrom: null });
  }) as unknown as typeof fetch;
  const box = await mount();
  const steps = () => all(box as unknown as Node, (n) => !!n.getAttribute?.("data-step")).length;
  expect(steps()).toBe(0);
  press(box, "Open all");
  await settle();
  expect(openNames(box)).toHaveLength(7);
  expect(steps()).toBe(7);
  press(box, "Close all");
  await settle();
  expect(openNames(box)).toEqual([]);
  expect(steps()).toBe(0);
});

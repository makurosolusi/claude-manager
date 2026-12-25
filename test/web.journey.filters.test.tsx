import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { TimelinePage, TimelineRow, TimelineState } from "../src/tasks/timeline.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { JourneyProjects } from "../src/web/components/journey.timeline.projects.tsx";
import { JourneyTimeline } from "../src/web/components/journey.timeline.view.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

const row = (id: number, state: TimelineState): TimelineRow => ({
  id, title: `Row ${id}`, state, status: state === "done" ? "done" : "todo", askedAt: Date.now() - 1000,
  closedAt: state === "done" ? Date.now() : null, pieces: [], marks: [], managerId: null, steps: [], moreSteps: 0,
});
const answer = (rows: TimelineRow[], next: string | null = null, counts = { open: 2, done: 161, cancelled: 0 }): TimelinePage =>
  ({ place: { root: "/p", name: "p" }, rows, next, knownFrom: null, counts });
const OPEN = [row(1, "next"), row(2, "stuck")];

type Node = { childNodes: Node[]; getAttribute?: (k: string) => string | null; textContent: string };
const all = (n: Node, hit: (n: Node) => boolean): Node[] => [...(hit(n) ? [n] : []), ...n.childNodes.flatMap((c) => all(c, hit))];

const realFetch = globalThis.fetch;
let restore = () => {};
const proto = () => Object.getPrototypeOf(tinyBox()) as { getBoundingClientRect: () => { width: number } };
let realRect: () => { width: number };
beforeAll(() => {
  restore = installTinyDom();
  realRect = proto().getBoundingClientRect;
  proto().getBoundingClientRect = () => ({ width: 900 });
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
/** Answers a read by its picked state; returns the states asked for. */
function serve(by: Record<string, TimelinePage>): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    if (url === "/api/session") return Response.json({ token: "tok" });
    const u = new URL(url, "http://x");
    if (u.pathname.endsWith("/projects")) return Response.json({ projects: [{ place: { root: "/p", name: "p" }, asked: 1, finished: 0, open: 1 }] });
    const state = u.searchParams.get("state") ?? "";
    asked.push(state);
    return Response.json(by[state]);
  }) as unknown as typeof fetch;
  return asked;
}
async function mount(element: ReactElement = createElement(JourneyTimeline, { project: "/p", kind: "tasks", range: { scale: "week", at: null }, onRange: () => {}, hidePaths: true })): Promise<HTMLElement> {
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(element));
  await settle();
  return box;
}
const pick = async (box: HTMLElement, label: string) => { press(box, label); await settle(); };

describe("timeline filter chips", () => {
  test("closed chips count every row and picking one reads it from the server", async () => {
    const asked = serve({ "": answer(OPEN, "0:1"), done: answer([row(9, "done")], "1:9") });
    const box = await mount();
    expect(box.textContent).toContain("All");
    expect(box.textContent).toContain("Done161");
    expect(box.textContent).toContain("Open2");
    await pick(box, "Done161");
    expect(asked).toEqual(["", "done", ""]);
    expect(box.textContent).toContain("Row 9");
    expect(box.textContent).not.toContain("Row 1");
    expect(box.textContent).toContain("Done161");
    expect(box.textContent).toContain("Open2");
    expect(box.textContent).toContain("Show more");
  });

  test("Open filters in the browser and offers no further page once every open row is loaded", async () => {
    const asked = serve({ "": answer([...OPEN, row(3, "done")], "1:3") });
    const box = await mount();
    expect(box.textContent).toContain("Show more");
    await pick(box, "Open2");
    expect(asked).toEqual([""]);
    expect(box.textContent).not.toContain("Row 3");
    expect(box.textContent).not.toContain("Show more");
  });

  test("an empty answer for a picked state says nothing matches", async () => {
    serve({ "": answer(OPEN), done: answer([]) });
    const box = await mount();
    await pick(box, "Done161");
    expect(box.textContent).toContain("Nothing here right now.");
    expect(box.textContent).not.toContain("Nothing happened");
  });

  test("the picked state stays on another stretch, and the parts of open work still count truly", async () => {
    const asked = serve({ "": answer(OPEN), done: answer([row(9, "done")]) });
    const timeline = (at: number | null) => createElement(JourneyTimeline, { project: "/p", kind: "tasks", range: { scale: "week", at }, onRange: () => {}, hidePaths: true });
    const box = await mount(timeline(null));
    await pick(box, "Done161");
    asked.length = 0;
    flushSync(() => root!.render(timeline(Date.now() - 400 * 86_400_000))); // before the calendar: read again
    await settle();
    expect(asked.sort()).toEqual(["", "done"]);
    expect(box.textContent).toContain("Stuck1");
    expect(box.textContent).toContain("Row 9");
    expect(box.textContent).not.toContain("Row 1");
    const done = all(box as unknown as Node, (n) => n.getAttribute?.("aria-pressed") === "true" && n.textContent === "Done161");
    expect(done).toHaveLength(1);
  });

  test("the legend holds the present state of the shown rows", async () => {
    serve({ "": answer([row(3, "done")]) });
    // The row has no drawn piece, so only its present state can put a word in the legend.
    const box = await mount();
    const legend = all(box as unknown as Node, (n) => n.getAttribute?.("aria-label") === "Colours and icons");
    expect(legend.map((n) => n.textContent)).toEqual(["Done"]);
  });

  test("all projects say what is not recorded once, with one legend of every state", async () => {
    serve({ "": answer(OPEN) });
    const box = await mount(createElement(JourneyProjects, { kind: "tasks", range: { scale: "week", at: null }, onRange: () => {}, hidePaths: true }));
    await settle();
    expect(box.textContent.split("are not recorded").length).toBe(2);
    expect(box.textContent).toContain("Kept for laterNot recorded");
  });
});

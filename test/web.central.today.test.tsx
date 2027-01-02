// Central's "Today" (docs/plans/ux-daily-pages-t1662.md): what it says, in what order, and who says it on each layout.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedsView } from "../src/needs/needs.types.ts";
import { CentralSide } from "../src/web/components/central.side.tsx";
import { CentralToday, RailVerdict, TodayLine, TodayView } from "../src/web/components/central.today.tsx";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import { forgetReads } from "../src/web/lib/api.client.ts";
import { todayItems, type TodayInput } from "../src/web/lib/central.today.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

let restore = (): void => undefined;
const realFetch = globalThis.fetch;
beforeAll(() => LazyDockCards.preload());
beforeAll(() => { restore = installTinyDom(); });
afterEach(() => { setCurrentLang("en"); globalThis.fetch = realFetch; forgetReads(); });
afterAll(async () => {
  closeManagersSocket();
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  restore();
});

// test-only fixtures
const QUIET: TodayInput = { needs: "ok", waits: 0, readOnly: false, stuckProjects: [], budget: null, due: 0, reminders: "ok", stuckTasks: 0, finished: 0, working: 0, others: "ok" };
const say = (over: Partial<TodayInput>) => todayItems({ ...QUIET, ...over });
const texts = (over: Partial<TodayInput>) => say(over).map((i) => i.text);
const busy: Partial<TodayInput> = { waits: 3, stuckProjects: [{ name: "acme-web", managerId: "m1" }], budget: { spentUsd: 15.2, limitUsd: 15 }, due: 2, stuckTasks: 1, finished: 4 };

describe("what it says", () => {
  test("most urgent first, in both languages", () => {
    expect(texts(busy)).toEqual(["3 things wait for you", "acme-web is stuck", "Today's limit is reached: about $15.20 of $15.00", "2 reminders are due", "1 task is stuck", "4 done since you left"]);
    setCurrentLang("id");
    expect(texts(busy)).toEqual(["3 hal menunggu Anda", "acme-web macet", "Batas hari ini tercapai: sekitar $15,20 dari $15,00", "2 pengingat sudah waktunya", "1 tugas macet", "4 selesai sejak Anda pergi"]);
    expect(say(busy)[1]!.action).toEqual({ label: "Buka chat-nya", href: "#/workspace?chat=m1" });
  });
  test("calm only when everything is known", () => {
    expect(texts({})).toEqual(["Nothing needs you."]);
    expect(texts({ working: 3 })).toEqual(["Nothing needs you. 3 managers at work."]);
    for (const over of [{ needs: "loading" }, { needs: "failed" }, { reminders: "loading" }, { reminders: "failed" }, { others: "loading" }, { others: "failed" }] as const)
      expect(say(over).some((i) => i.calm || /Nothing needs you/.test(i.text))).toBe(false);
    expect(texts({ others: "failed" })).toEqual(["Nothing waits for you; some checks failed"]);
    expect(texts({ reminders: "failed" })).toEqual(["Couldn't read your reminders"]);
  });
  test("a failed needs read offers Try again and keeps the rest", () => {
    const out = say({ needs: "failed", due: 1 });
    expect(out[0]).toMatchObject({ text: "Couldn't check what waits for you", action: { run: "retry" } });
    expect(out[1]!.text).toBe("1 reminder is due");
  });
  test("a stopped service is one calm line with no retry, and nothing else is claimed about it", () => {
    const out = say({ needs: "failed", others: "failed", hostDown: true });
    expect(out).toEqual([{ key: "down", tone: "neutral", text: "The background service is off, so what waits for you and your projects can't be checked.", calm: true }]);
  });
  test("no limit line without a limit; a pause says so; read-only says it can only be looked at", () => {
    expect(texts({}).join()).not.toContain("limit");
    expect(texts({ budget: "paused" })).toEqual(["Paused by budget"]);
    expect(say({ waits: 1, readOnly: true })[0]!.hint).toBe("You can look here, not answer.");
  });
});

test("three lines are shown; the rest open in place", () => {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(<TodayView items={say(busy)} onRetry={() => {}} onNavigate={() => {}} />));
  expect(box.textContent).toContain("Today's limit");
  expect(box.textContent).not.toContain("reminders are due");
  flushSync(() => press(box, "3 more"));
  expect(box.textContent).toContain("4 done since you left");
  flushSync(() => root.unmount());
});

test("the live region wraps the list, so it is still read as a list", () => {
  const html = renderToStaticMarkup(<TodayView items={say(busy)} onRetry={() => {}} onNavigate={() => {}} />);
  expect(html).not.toMatch(/<ul[^>]*role=/);
  expect(html).toMatch(/<div role="status"[^>]*><ul/);
});

test("Try again reads again exactly what failed", async () => {
  const asked: string[] = [];
  // The needs list and the reminders answer; the budget, the board and "since you left" do not.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    // The board's read asks for the page token first.
    if (url.includes("/api/session")) return Response.json({ token: "t" });
    if (url.includes("/api/needs")) return Response.json({ ...NEEDS, items: [], count: 0 });
    if (url.includes("/api/reminders")) return Response.json({ items: [], due: 0 });
    return Response.json({ error: "broken" }, { status: 500 });
  }) as unknown as typeof fetch;
  const warn = console.warn;
  console.warn = () => {};
  const box = tinyBox();
  const root = createRoot(box);
  let overview = 0;
  try {
    flushSync(() => root.render(<CentralToday overview={{ data: null, problem: "error" }} chat="c1" readOnly={false} onRetryOverview={() => void overview++} onNavigate={() => {}} />));
    await Bun.sleep(50);
    asked.length = 0;
    flushSync(() => press(box, "Try again"));
    await Bun.sleep(50);
    expect(overview).toBe(1);
    for (const path of ["/api/budget", "/since", "/board"]) expect(asked.filter((u) => u.includes(path))).not.toEqual([]);
    expect(asked.filter((u) => u.includes("/api/reminders"))).toEqual([]);
  } finally {
    flushSync(() => root.unmount());
    console.warn = warn;
  }
});

test("each line has the icon of its kind in its tone, the same one in the list and on the phone", () => {
  const list = (over: Partial<TodayInput>) => renderToStaticMarkup(<TodayView items={say(over)} onRetry={() => {}} onNavigate={() => {}} />);
  const phone = (over: Partial<TodayInput>) => renderToStaticMarkup(<TodayLine items={say(over)} onOpen={() => {}} />);
  const spent: Partial<TodayInput> = { budget: { spentUsd: 15.2, limitUsd: 15 } };
  for (const out of [list(spent), phone(spent)]) {
    expect(out).toMatch(/lucide-coins [^"]*text-tone-danger-fg/);
    expect(out).not.toContain("rounded-full bg-current");
  }
  expect(list({ due: 1 })).toContain("lucide-clock");
  expect(list({ needs: "loading" })).toContain('data-act="look"');
});

test("phone: one line with the first thing and how many more; none when calm", () => {
  const line = (over: Partial<TodayInput>) => renderToStaticMarkup(<TodayLine items={say(over)} onOpen={() => {}} />);
  expect(line({ waits: 3, due: 1, finished: 1 })).toContain("3 things wait for you · 2 more");
  expect(line({})).toBe("");
  expect(line({ needs: "failed" })).toContain("check what waits for you");
});

const data: DockData = {
  run: { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true }, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { model: "claude-opus-4-7", usedPct: 1, costUsd: 0 },
  board: null, onOpenBoard: () => {},
};

test("the Overview's headline steps aside only while the rail says it: rail shown, rail hidden, phone", () => {
  const dock = (rail: boolean, docked: boolean) => renderToStaticMarkup(<RailVerdict.Provider value={rail}>{createElement(ChatDock, { docked, ...data })}</RailVerdict.Provider>);
  const headline = /Checking…|Couldn&#x27;t check what waits/;
  expect(dock(true, true)).not.toMatch(headline); // rail shown
  expect(dock(false, true)).toMatch(headline); // rail hidden
  expect(dock(false, false)).toMatch(headline); // phone drawer
});

const QUESTION = "Publish 2.4 today?";
const NEEDS: NeedsView = {
  items: [{ key: "question:1", keys: ["question:1"], kind: "question", at: Date.now(), managerId: "c1", taskId: null, title: QUESTION, tone: "warning", options: ["Yes", "No"], canSnooze: true }],
  count: 1, later: 0, laterItems: [], closed: [], partial: [], at: Date.now(),
};
const host = () => {
  globalThis.fetch = (async (input: string | URL | Request) => (String(input).includes("/api/needs") ? Response.json(NEEDS) : Response.json({ error: "broken" }, { status: 500 }))) as unknown as typeof fetch;
};

async function drawn(node: ReactNode, check: (box: HTMLElement) => void): Promise<void> {
  host();
  const warn = console.warn;
  console.warn = () => {};
  const box = tinyBox();
  const root = createRoot(box);
  try {
    flushSync(() => root.render(node));
    await Bun.sleep(50);
    check(box);
  } finally {
    flushSync(() => root.unmount());
    console.warn = warn;
  }
}

test("the rail's Today box counts what waits and lists it right under, with no second heading and no Open button", async () => {
  await drawn(<CentralSide readOnly={false} onNavigate={() => {}} />, (box) => {
    const said = box.textContent!;
    expect(said.split("1 thing waits for you")).toHaveLength(2);
    expect(said.split(QUESTION)).toHaveLength(2);
    expect(said.indexOf(QUESTION)).toBeGreaterThan(said.indexOf("1 thing waits for you"));
    expect(said.indexOf(QUESTION)).toBeLessThan(said.indexOf("Couldn't read your reminders"));
    expect(said).not.toContain("Needs you1");
    expect(() => press(box, "Open")).not.toThrow(); // the reminder's link
    expect(markupOf(box).match(/>Open<\/>/g)).toHaveLength(1);
  });
});

test("beside the rail the Overview's Needs you is a small tile; without the rail it is the card with the question", async () => {
  const dock = (rail: boolean) => <RailVerdict.Provider value={rail}>{createElement(ChatDock, { docked: true, ...data })}</RailVerdict.Provider>;
  await drawn(dock(true), (box) => {
    expect(box.textContent).toContain("1, listed on the left");
    expect(box.textContent).not.toContain(QUESTION);
    expect(() => press(box, "Needs you1, listed on the left")).not.toThrow();
  });
  setCurrentLang("id");
  await drawn(dock(true), (box) => expect(box.textContent).toContain("1, ada di kiri"));
  setCurrentLang("en");
  await drawn(dock(false), (box) => {
    expect(box.textContent).toContain(QUESTION);
    expect(box.textContent).not.toContain("listed on the left");
  });
});

test("on screen it says it is there, and never calls a failed check calm", async () => {
  globalThis.fetch = (async () => Response.json({ error: "broken" }, { status: 500 })) as unknown as typeof fetch;
  const shown: boolean[] = [];
  const warn = console.warn;
  console.warn = () => {};
  const box = tinyBox();
  const root = createRoot(box);
  try {
    flushSync(() => root.render(<CentralToday overview={{ data: null, problem: "error" }} readOnly={false} onRetryOverview={() => {}} onNavigate={() => {}} onShown={(s) => shown.push(s)} />));
    await Bun.sleep(50);
    expect(box.textContent).toContain("Couldn't read your reminders");
    expect(box.textContent).not.toContain("Nothing needs you");
    flushSync(() => root.unmount());
    expect(shown).toEqual([true, false]);
  } finally {
    console.warn = warn;
  }
});

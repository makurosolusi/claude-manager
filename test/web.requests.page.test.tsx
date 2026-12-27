import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { TimelineRow } from "../src/tasks/timeline.types.ts";
import type { AskRow } from "../src/web/components/requests.screen.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { readManagers } from "../src/web/lib/managers.list.shared.ts";
import { setFocusPick } from "../src/web/lib/companion.focus.ts";
import { installTinyDom, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";
import type { RequestRow, RequestsPage as Page } from "../src/tasks/requests.types.ts";
import { RequestsScreen } from "../src/web/components/requests.screen.tsx";
import { requestsShown, requestsToggleHref } from "../src/web/components/requests.toggle.tsx";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { RequestsPage, requestHref, requestStart, requestsTimelineHref } from"../src/web/pages/requests.page.tsx";
import { StartManager } from "../src/web/components/requests.row.tsx";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { hashHref, parseHash } from "../src/web/lib/hash.route.ts";
import { ALL_PROJECTS, dayOf, patchRequests, readPageOne, requestsState, resetRequests, takePage } from "../src/web/lib/requests.store.ts";
import { closeHref } from "../src/web/lib/tasks.route.ts";

const NOW = Date.now();
const today = dayOf(NOW);
const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: "Fix the form", label: null, state: "working", status: null,
  askedAt: NOW, updatedAt: NOW, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null, ...over,
});
const page = (rows: RequestRow[]): Page => ({ days: [{ day: today, rows, talks: [] }], next: null });
const params = (hash: string) => parseHash(hash).params;
const viewHref = (extra: Record<string, string>) => hashHref("/requests", extra);

const realFetch = globalThis.fetch;
// The pick is the app's one: its chip would show in a later test file's message box.
afterEach(() => { setFocusPick(null); resetRequests(); globalThis.fetch = realFetch; });

describe("every project", () => {
  test("global page asks for all", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return Response.json(page([row()]));
    }) as typeof fetch;
    await readPageOne(ALL_PROJECTS);
    const url = asked.find((u) => u.includes("/api/tasks/requests"))!;
    expect(url).toContain("all=1");
    expect(url).not.toContain("project=");
    expect(requestsState("/p").days).toEqual([]);
  });

  test("row names its project", () => {
    takePage(ALL_PROJECTS, page([row({ place: { root: "~/shop", name: "shop-front" } })]), today);
    const html = renderToStaticMarkup(createElement(RequestsView, { project: ALL_PROJECTS, hidePaths: true, readOnly: false }));
    expect(html).toContain("shop-front");
  });

  test("Ask leads to the request's chat, else its project, else nowhere", () => {
    const roots = [{ id: "r1", name: "shop", path_display: "~/shop" }];
    const place = { root: "~/shop", name: "shop" };
    expect(requestHref(row({ place }), roots)).toContain("chat=m1");
    expect(requestHref(row({ managerId: null, place }), roots)).toContain("root=r1");
    expect(requestHref(row({ managerId: null }), roots)).toBeUndefined();
    const gone = requestHref(row({ chatOpen: false, place }), roots)!;
    expect(gone).toContain("root=r1");
    expect(gone).not.toContain("m1");
    expect(requestHref(row({ chatOpen: false }), roots)).toBeUndefined();
  });

  test("failed read shows Retry", () => {
    patchRequests(ALL_PROJECTS, { failed: true });
    const html = renderToStaticMarkup(createElement(RequestsScreen, { project: ALL_PROJECTS, readOnly: false, askHref: () => undefined, params: params("#/requests"), viewHref }));
    expect(html).toContain("Try again");
    expect(html).not.toContain("No requests yet");
  });
});

describe("a row on the page", () => {
  const HOUR = 3_600_000;
  const roots = [{ id: "r1", name: "shop", path_display: "~/shop" }];
  const place = { root: "~/shop", name: "shop" };
  const turn = (over: Partial<RequestRow> = {}) => row({ state: "next", status: "todo", managerId: null, place, askedAt: NOW - 2 * HOUR, movedAt: NOW - 2 * HOUR, ...over });
  const view = (rows: RequestRow[]) => {
    takePage(ALL_PROJECTS, page(rows), today);
    return renderToStaticMarkup(createElement(RequestsView, { project: ALL_PROJECTS, hidePaths: true, readOnly: false }));
  };
  const chat = (over: Partial<ManagerRow> = {}) => ({ id: "m9", projectKey: "-p", status: "idle", ...over }) as ManagerRow;

  test("a request nobody was told about says so; one that has a manager waits its turn", () => {
    expect(view([turn()])).toContain("Nobody was told about this yet");
    resetRequests();
    expect(view([turn({ managerId: "m1" })])).toContain("Waiting its turn");
  });

  test("Start a manager is offered only while the list was read and no manager is live", () => {
    expect(requestStart(turn(), [], roots)).toEqual({ label: "Start a manager", href: "#/workspace?root=r1" });
    expect(requestStart(turn(), [chat({ status: "exited" })], roots)?.label).toBe("Start a manager");
    expect(requestStart(turn(), [chat()], roots)).toBeUndefined();
    expect(requestStart(turn(), undefined, roots)).toBeUndefined();
    expect(requestStart(turn(), [], [])).toBeUndefined();
  });

  test("with the project on the row, its live manager gets it, else one is started", () => {
    const here = turn({ project: "-p" });
    expect(requestStart(here, [chat()], roots)).toMatchObject({ managerId: "m9" });
    expect(requestStart(here, [chat()], roots)!.label).toStartWith("Give to ");
    expect(requestStart(here, [chat({ projectKey: "-other" })], roots)).toEqual({ label: "Start a manager", href: "#/workspace?root=r1" });
    expect(requestStart(here, undefined, roots)).toBeUndefined();
  });

  test("pressing Give to sends the write once, and a read-only dashboard has no button", async () => {
    const restore = installTinyDom();
    Object.assign(document.body, { append: (el: Node) => void document.body.appendChild(el) }); // the toast region
    const sent: unknown[] = [];
    let write = true;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/session")) return Response.json({ token: "tok", write });
      if (url.includes("/assign")) { sent.push(JSON.parse(String(init!.body))); return Response.json({ task: {}, was: { status: "todo" } }); }
      if (url.includes("/api/tasks/requests")) return Response.json(page([turn({ project: "-p" })]));
      if (url.includes("/api/workspace/roots")) return Response.json({ roots });
      if (url.startsWith("/api/managers")) return Response.json({ managers: [chat()], others: [], max: 5 });
      return Response.json({});
    }) as typeof fetch;
    const label = requestStart(turn({ project: "-p" }), [chat()], roots)!.label;
    const hash = location.hash;
    const onPage = async (check: (box: HTMLElement) => Promise<void>) => {
      const box = tinyBox();
      const root = createRoot(box);
      try {
        resetSession();
        location.hash = "#/requests"; // another file's test may have left the address on a timeline
        flushSync(() => root.render(createElement(RequestsPage)));
        // Until the list is read and drawn: longer than usual when another test file ran in this process first.
        // The rows of the last mount are held, and have buttons until this one knows it is read-only.
        const settled = () => (write ? box.textContent.includes(label) : box.textContent.includes("Nobody was told") && !box.textContent.includes(label));
        for (let i = 0; i < 100 && !settled(); i++) { await Bun.sleep(10); flushSync(() => {}); }
        await check(box);
      } finally {
        root.unmount();
        await Bun.sleep(20);
        // The answers are shared by the whole process: a read-only one would hide buttons in a later file.
        resetStore();
        resetSession();
      }
    };
    try {
      await onPage(async (box) => {
        // The row's buttons ignore the second click of a double click, so this click says it is the first one (`press` does not).
        const click = (n: Node): boolean => {
          const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { onClick?: (e: object) => void } | undefined;
          if (props?.onClick && n.textContent === label) return props.onClick({ detail: 1, currentTarget: {} }), true;
          return [...n.childNodes].some(click);
        };
        expect(click(box)).toBe(true);
        expect(click(box)).toBe(true);
        await Bun.sleep(50);
        expect(sent).toEqual([{ managerId: "m9", from: null }]);
      });
      write = false;
      await onPage(async (box) => {
        expect(box.textContent).toContain("Nobody was told about this yet");
        expect(box.textContent).not.toContain(label);
      });
    } finally {
      await readManagers(async () => ({ managers: [], others: [], max: 5 })); // the last list read is remembered too
      location.hash = hash;
      restore();
    }
  });

  test("the offer stands on the row", () => {
    takePage(ALL_PROJECTS, page([turn()]), today);
    const html = renderToStaticMarkup(createElement(StartManager, { value: (r: RequestRow) => requestStart(r, [], roots) as { label: string; href: string } }, createElement(RequestsView, { project: ALL_PROJECTS, hidePaths: true, readOnly: false })));
    expect(html).toContain('href="#/workspace?root=r1"');
    expect(html).toContain(">Start a manager</a>");
  });

  test("the time it has not moved shows only when it differs from the age", () => {
    const same = view([turn({ state: "stuck", managerId: "m1" })]);
    expect(same).not.toContain('<span aria-hidden="true">2 h</span>');
    expect(same).toContain(">No movement for 2 h</span>");
    expect(same).toContain('title="No movement for 2 h · ');
    resetRequests();
    expect(view([turn({ state: "stuck", movedAt: NOW - HOUR })])).toContain('<span aria-hidden="true">1 h</span>');
  });

  test("a message not filed yet keeps the room of the actions, and a lone menu takes no line on a phone", () => {
    const unfiled = view([turn({ id: null, key: "M:1", status: null, state: "received" })]);
    expect(unfiled).toContain("@[54rem]:w-60");
    resetRequests();
    expect(view([turn()])).toContain("max-sm:not-has-[form]:absolute");
    resetRequests();
    expect(view([turn({ state: "stuck" })])).not.toContain("max-sm:not-has-[form]:absolute");
  });
});

describe("the timeline", () => {
  let restore = () => {};
  let root: Root | null = null;
  let moved: string[] = [];
  let unstub = () => {};
  beforeAll(() => { restore = installTinyDom(); unstub = stubDialog(); });
  afterAll(async () => { await Bun.sleep(20); unstub(); restore(); });
  afterEach(() => { root?.unmount(); root = null; moved = []; resetSession(); });

  const timelineRow = (id: number, over: Partial<TimelineRow> = {}): TimelineRow => ({
    id, title: `Request ${id}`, state: "working", status: "in_progress", askedAt: NOW - 1000, closedAt: null,
    pieces: [{ from: NOW - 1000, to: null, state: "working" }], marks: [], managerId: "m1", chatOpen: true, steps: [], moreSteps: 0, ...over,
  });
  async function mount(project: string, query: string, askHref: (r: AskRow) => string | undefined = () => undefined) {
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      if (url === "/api/session") return Response.json({ token: "tok" });
      asked.push(url);
      if (url.includes("/timeline/projects")) return Response.json({ projects: [] });
      if (url.includes("/timeline?")) return Response.json({ place: { root: "/p", name: "p" }, rows: [timelineRow(1), timelineRow(2, { managerId: null, chatOpen: undefined })], next: null, knownFrom: null });
      if (url.includes("/api/tasks/requests/")) return Response.json({ error: "gone" }, { status: 404 });
      return Response.json(page([]));
    }) as unknown as typeof fetch;
    Object.assign(location, { replace: (href: string) => moved.push(href) });
    const box = tinyBox();
    root = createRoot(box);
    flushSync(() => root!.render(createElement(RequestsScreen, { project, readOnly: false, askHref, params: params(query), viewHref })));
    await Bun.sleep(20);
    flushSync(() => {});
    return { box, asked };
  }

  test("the switch moves between List and Timeline, keeping the stretch", async () => {
    const list = await mount("/p", "#/requests?scale=week&at=5");
    press(list.box, "Timeline");
    expect(moved).toEqual(["#/requests?mode=timeline&scale=week&at=5"]);
    press(list.box, "List");
    expect(moved[1]).toBe("#/requests");
    const html = renderToStaticMarkup(createElement(RequestsScreen, { project: "/p", readOnly: false, askHref: () => undefined, params: params("#/requests?mode=timeline"), viewHref }));
    expect(html).toContain('aria-pressed="true" class="');
    expect(html).toMatch(/<h2[^>]*><svg[^>]*lucide-clipboard-list/);
    expect(html.indexOf('aria-pressed="false"')).toBeLessThan(html.indexOf('aria-pressed="true"'));
  });

  test("it replaces the list: each place reads its own timeline and not the list", async () => {
    patchRequests("/p", { failed: true });
    const one = await mount("/p", "#/requests?mode=timeline");
    expect(one.asked.some((u) => u.includes("/api/tasks/timeline?project=%2Fp&kind=requests"))).toBe(true);
    expect(one.asked.some((u) => u.includes("/api/tasks/requests"))).toBe(false);
    expect(one.box.textContent).not.toContain("Try again");
    root!.unmount();
    const every = await mount(ALL_PROJECTS, "#/requests?mode=timeline");
    expect(every.asked.some((u) => u.includes("/api/tasks/timeline/projects?kind=requests"))).toBe(true);
    expect(every.asked.some((u) => u.includes("/api/tasks/requests"))).toBe(false);
  });

  test.each(["/p", ALL_PROJECTS])("the chart of %s scrolls inside its own box, so its dates, scrollbar and pane stay in sight", async (project) => {
    const { box } = await mount(project, "#/requests?mode=timeline");
    type El = Element & { parentNode: El | null };
    const nodes = (n: El): El[] => [n, ...[...n.childNodes].flatMap((c) => nodes(c as El))];
    const classes = (n: El) => (n.getAttribute?.("class") ?? "").split(" ");
    const header = nodes(box as unknown as El).find((n) => n.getAttribute?.("data-gantt-header") != null)!;
    const above: El[] = [];
    for (let n = header.parentNode; n && n.getAttribute?.("id") !== "workspace-requests"; n = n.parentNode) above.push(n);
    const frame = above.findIndex((n) => n.tagName === "SECTION");
    // Where the page itself scrolls (#/requests) no parent bounds the chart, so it is bounded by the window.
    expect(classes(above[frame]!)).toContain("max-h-[calc(100dvh-6rem)]");
    // Where a parent is bounded, no box in between may grow to its content's height.
    const stretched = above.slice(frame + 1).filter((n) => classes(n).includes("flex-1"));
    expect(stretched.length).toBeGreaterThan(0);
    for (const n of stretched) expect(classes(n)).toContain("min-h-0");
  });

  test("Ask follows the list's rule and a row opens its details", async () => {
    const roots = [{ id: "r1", name: "shop", path_display: "/p" }];
    const { box, asked } = await mount("/p", "#/requests?mode=timeline", (r) => requestHref(r, roots));
    expect(box.textContent.split("Ask").length - 1).toBe(1);
    press(box, "Ask");
    expect(location.hash).toContain("chat=m1");
    const nodes = (n: Node): Node[] => [n, ...[...n.childNodes].flatMap(nodes)];
    const main = nodes(box).find((n) => (n as Element).getAttribute?.("aria-label")?.startsWith("Request 1."))!;
    const key = Object.keys(main).find((k) => k.startsWith("__reactProps$"))!;
    flushSync(() => (main as unknown as Record<string, { onClick: () => void }>)[key]!.onClick());
    await Bun.sleep(20);
    expect(asked.some((u) => u.includes("/api/tasks/requests/") && u.includes("1"))).toBe(true);
    location.hash = "";
  });

  test("a row opens the window, which walks the rows as the timeline shows them and has the row's Ask", async () => {
    const roots = [{ id: "r1", name: "shop", path_display: "/p" }];
    const { box } = await mount("/p", "#/requests?mode=timeline", (r) => requestHref(r, roots));
    type El = Element & { querySelectorAll: unknown };
    const nodes = (n: El): El[] => [n, ...[...n.childNodes].flatMap((c) => nodes(c as El))];
    const lists = nodes(box as unknown as El).filter((n) => n.getAttribute?.("data-requests") != null);
    expect(lists.map((n) => n.getAttribute("data-requests"))).toEqual(["1,2"]);
    // The tiny page has no selectors: the section answers with the lists drawn in it.
    Object.assign(nodes(box as unknown as El).find((n) => n.getAttribute?.("id") === "workspace-requests")!, { querySelectorAll: () => lists });
    const main = nodes(box as unknown as El).find((n) => n.getAttribute?.("aria-label")?.startsWith("Request 1."))!;
    const props = Object.entries(main).find(([k]) => k.startsWith("__reactProps$"))![1] as { onClick: () => void };
    flushSync(() => props.onClick());
    await Bun.sleep(20);
    flushSync(() => {});
    const dialog = () => nodes(box as unknown as El).find((n) => n.tagName === "DIALOG")!;
    expect(dialog().textContent).toContain("Request 1");
    expect(dialog().textContent).toContain("1 of 2");
    const asks = () => nodes(dialog()).filter((n) => n.tagName === "BUTTON" && n.textContent === "Ask").length;
    expect(asks()).toBe(1);
    flushSync(() => press(box, "Next"));
    await Bun.sleep(20);
    flushSync(() => {});
    expect(dialog().textContent).toContain("Request 2");
    expect(dialog().textContent).toContain("2 of 2");
    expect(asks()).toBe(0); // it has no chat
    flushSync(() => press(box, "Previous"));
    await Bun.sleep(20);
    flushSync(() => {});
    flushSync(() => press(dialog() as unknown as HTMLElement, "Ask"));
    await Bun.sleep(20);
    flushSync(() => {});
    expect(dialog().textContent).toBe("");
    expect(location.hash).toContain("chat=m1");
    location.hash = "";
  });

  test("a project's link in the all-projects timeline is that project's own timeline", () => {
    const roots = [{ id: "r1", name: "shop", path_display: "~/shop" }];
    expect(requestsTimelineHref({ root: "~/shop", name: "shop" }, { scale: "month", at: null }, roots)).toBe("#/workspace?root=r1&view=requests&mode=timeline&scale=month");
    expect(requestsTimelineHref({ root: "~/gone", name: "gone" }, { scale: "week", at: null }, roots)).toBeUndefined();
  });

  test("the server's full project path finds the project whose shown path is shortened", () => {
    const roots = [{ id: "/Users/x/Projects/demo", name: "demo", path_display: "~/Projects/demo" }];
    const place = { root: "/Users/x/Projects/demo", name: "demo" };
    const project = `root=${encodeURIComponent(roots[0]!.id)}`;
    expect(requestsTimelineHref(place, { scale: "week", at: null }, roots)).toContain(project);
    expect(requestHref(row({ managerId: null, place }), roots)).toContain(project);
  });
});

describe("the project's full page", () => {
  test("view=requests goes back to the same chat", () => {
    const open = requestsToggleHref(params("#/workspace?root=r1&chat=c1&tasks=1"));
    expect(open).toBe("#/workspace?root=r1&chat=c1&view=requests");
    expect(requestsShown(params(open))).toBe(true);
    expect(requestsToggleHref(params(open))).toBe("#/workspace?root=r1&chat=c1");
    expect(closeHref(params(open))).toBe("#/workspace?root=r1&chat=c1");
  });
});

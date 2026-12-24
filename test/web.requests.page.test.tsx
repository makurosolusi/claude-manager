import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RequestRow, RequestsPage as Page } from "../src/tasks/requests.types.ts";
import { RequestsScreen } from "../src/web/components/requests.screen.tsx";
import { requestsShown, requestsToggleHref } from "../src/web/components/requests.toggle.tsx";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { requestHref } from "../src/web/pages/requests.page.tsx";
import { parseHash } from "../src/web/lib/hash.route.ts";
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

const realFetch = globalThis.fetch;
afterEach(() => { resetRequests(); globalThis.fetch = realFetch; });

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
    const html = renderToStaticMarkup(createElement(RequestsScreen, { project: ALL_PROJECTS, readOnly: false, askHref: () => undefined }));
    expect(html).toContain("Try again");
    expect(html).not.toContain("No requests yet");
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

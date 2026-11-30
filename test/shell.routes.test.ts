import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Breadcrumb } from "../src/web/components/shell.breadcrumb.tsx";
import { NavGroups } from "../src/web/components/shell.sidebar.tsx";
import { activeNav, crumbs, NAV_GROUPS, showRange } from "../src/web/lib/shell.routes.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

// The managers socket (behind the nav badge) reads `location` when first created during render.
const g = globalThis as { location?: unknown };
const hadLocation = "location" in g;
beforeAll(() => { if (!hadLocation) g.location = { protocol: "http:", host: "127.0.0.1:5755", hostname: "127.0.0.1", port: "5755", hash: "" }; });
afterEach(closeManagersSocket);
afterAll(() => { if (!hadLocation) delete g.location; });

// Every route renderPage in app.routes.tsx handles, with the nav item that must be highlighted.
const ROUTES: [string, string | undefined][] = [
  ["/", "/"], ["/projects", "/projects"], ["/sessions", "/sessions"], ["/sessions/abc-123", "/sessions"],
  ["/roles", "/roles"], ["/agents", "/agents"], ["/agents/reviewer", "/agents"],
  ["/policy", "/policy"], ["/policy/audit", "/policy"],
  ["/managers", "/managers"], ["/managers/needs-you", "/managers"], ["/managers/budget", "/managers"],
  ["/managers/brain/proj", "/managers"], ["/managers/m-1", "/managers"], ["/live", "/managers"],
  ["/claude", "/claude"], ["/machine", "/machine"], ["/nope", undefined],
];

test("every route highlights exactly its nav item; Agents no longer lights up on /policy", () => {
  for (const [path, want] of ROUTES) expect([path, activeNav(path)]).toEqual([path, want]);
  expect(activeNav("/policy")).not.toBe("/agents");
  expect(activeNav("/projectsx")).toBeUndefined();
});

test("nav groups are Monitor, Control, System with Managers carrying the badge", () => {
  expect(NAV_GROUPS.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
    ["Monitor", ["Overview", "Projects", "Sessions", "Roles"]],
    ["Control", ["Managers", "Agents", "Protection"]],
    ["System", ["Claude", "Machine"]],
  ]);
  expect(NAV_GROUPS.flatMap((g) => g.items).filter((i) => i.badge).map((i) => [i.label, i.badge])).toEqual([["Managers", "needs"], ["Protection", "notices"]]);
});

test("the range picker shows on analytics pages and Protection (what happened) only", () => {
  for (const p of ["/", "/projects", "/sessions", "/roles", "/policy"]) expect(showRange(p)).toBe(true);
  for (const p of ["/agents", "/live", "/managers", "/sessions/abc", "/claude", "/machine"]) expect(showRange(p)).toBe(false);
});

test("detail routes show the parent crumb as a link", () => {
  expect(crumbs("/sessions/abc")).toEqual([{ label: "Sessions", path: "/sessions" }, { label: "abc" }]);
  expect(crumbs("/managers/m-1")).toEqual([{ label: "Managers", path: "/managers" }, { label: "m-1" }]);
  expect(crumbs("/agents/code%20reviewer")).toEqual([{ label: "Agents", path: "/agents" }, { label: "code reviewer" }]);
  expect(crumbs("/policy/audit")).toEqual([{ label: "Protection" }]);
  expect(crumbs("/live")[0]).toEqual({ label: "Managers", path: "/managers" });
  expect(crumbs("/")).toEqual([{ label: "Overview" }]);
  expect(crumbs("/nope")).toEqual([{ label: "Not found" }]);
});

test("sidebar links keep a non-default range, mark the active link, and use the grouped markup", () => {
  const html = renderToStaticMarkup(createElement(NavGroups, { path: "/policy", range: "7d" }));
  expect(html).toContain('aria-label="Main"');
  expect(html).toContain('href="#/projects?range=7d"');
  expect(html).toMatch(/<a href="#\/policy\?range=7d" aria-current="page"/);
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html.match(/<h2/g)).toHaveLength(3);
  expect(html.match(/<ul aria-labelledby/g)).toHaveLength(3);
  // The default range stays out of the URL.
  expect(renderToStaticMarkup(createElement(NavGroups, { path: "/", range: "30d" }))).toContain('href="#/projects"');
});

test("rail mode keeps labels for screen readers and turns headings sr-only", () => {
  const html = renderToStaticMarkup(createElement(NavGroups, { path: "/", range: "30d", rail: true }));
  expect(html).toContain('<span class="sr-only">Overview</span>');
  expect(html).toMatch(/<h2[^>]*class="sr-only"/);
});

test("breadcrumb links the parent with the range and marks the leaf as the current page", () => {
  const html = renderToStaticMarkup(createElement(Breadcrumb, { path: "/sessions/abc", range: "7d" }));
  expect(html).toContain('aria-label="Breadcrumb"');
  expect(html).toContain('href="#/sessions?range=7d"');
  expect(html).toMatch(/aria-current="page"[^>]*>abc</);
});

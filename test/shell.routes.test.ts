import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Breadcrumb, withName } from "../src/web/components/shell.breadcrumb.tsx";
import { divisionIdOf } from "../src/web/lib/use.division.name.ts";
import { NavGroups } from "../src/web/components/shell.sidebar.tsx";
import { renderPage } from "../src/web/app.routes.tsx";
import { NAV_ICON } from "../src/web/lib/icon.map.ts";
import { logsHrefFromActivity } from "../src/web/pages/logs.page.tsx";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { mergeItems } from "../src/web/lib/palette.sources.ts";
import { activeNav, crumbs, NAV_GROUPS, showCrumbs, showRange, showsCost } from "../src/web/lib/shell.routes.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

// The managers socket (behind the nav badge) reads `location` when first created during render.
const g = globalThis as { location?: unknown };
const hadLocation = "location" in g;
beforeAll(() => { if (!hadLocation) g.location = { protocol: "http:", host: "127.0.0.1:5755", hostname: "127.0.0.1", port: "5755", hash: "" }; });
afterEach(closeManagersSocket);
afterAll(() => { if (!hadLocation) delete g.location; });

// Every route renderPage in app.routes.tsx handles, with the nav item that must be highlighted.
const ROUTES: [string, string | undefined][] = [
  ["/", "/"], ["/analytics", "/analytics"], ["/logs", "/logs"], ["/memory", "/memory"], ["/memory/proj", "/memory"], ["/memory/_global", "/memory"],
  ["/projects", "/projects"], ["/sessions", "/sessions"], ["/sessions/abc-123", "/sessions"],
  ["/roles", "/agents"], ["/agents", "/agents"], ["/agents/reviewer", "/agents"],
  ["/settings", "/settings"], ["/settings/protection", "/settings"], ["/settings/claude-code", "/settings"], ["/reminders", "/reminders"], ["/jobs", "/jobs"], ["/jobs/j3", "/jobs"],
  ["/managers", "/managers"], ["/managers/needs-you", "/managers"],
  ["/managers/brain/proj", "/managers"], ["/managers/m-1", "/managers"], ["/live", "/managers"],
  ["/machine", "/machine"], ["/remotes", "/remotes"], ["/nodes", "/remotes"], ["/telegram", "/telegram"], ["/nope", undefined],
];

test("every route highlights exactly its nav item; Settings lights up on each of its sections", () => {
  for (const [path, want] of ROUTES) expect([path, activeNav(path)]).toEqual([path, want]);
  expect(activeNav("/settingsx")).toBeUndefined();
  expect(activeNav("/projectsx")).toBeUndefined();
});

test("every old and new hash renders its own page, never the 404; an unknown one does not", () => {
  const ctx = { since: "", range: "30d" as const, dataVersion: 0 };
  const page = (hash: string) => (renderPage(parseHash(hash), ctx) as { type: { name: string } }).type.name;
  for (const [path, nav] of ROUTES) expect([path, page(`#${path}?range=7d`) === "NotFoundPage"]).toEqual([path, nav === undefined]);
  expect([page(""), page("#/"), page("#/analytics"), page("#/memory/proj"), page("#/memory/_global"), page("#/managers/brain/proj"), page("#/roles")])
    .toEqual(["HomePage", "HomePage", "AnalyticsPage", "MemoryPage", "MemoryPage", "BrainPage", "RolesPage"]);
  expect([page("#/nodes"), page("#/remotes")]).toEqual(["RemotesPage", "RemotesPage"]);
});

test("nav groups put Home first, then Team and Activity, Analytics, System; Managers counts what waits, Logs the unread notices, Reminders the due ones", () => {
  expect(NAV_GROUPS.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
    ["Work", ["Home", "Workspace", "Notes", "Browser"]],
    ["Team", ["Managers", "Agents", "Divisions", "Market"]],
    ["Activity", ["Logs", "Reminders", "Jobs", "Memory"]],
    ["Analytics", ["Usage", "Projects", "Sessions"]],
    ["System", ["Machine", "Remotes", "Contacts", "Messages", "Telegram"]],
  ]);
  expect(NAV_GROUPS.flatMap((g) => g.items).filter((i) => i.badge).map((i) => [i.label, i.badge])).toEqual([["Managers", "needs"], ["Logs", "notices"], ["Reminders", "reminders"]]);
});

test("Bot faces is not in the sidebar but its route, title and palette entry still work", () => {
  expect(NAV_GROUPS.flatMap((g) => g.items).some((i) => i.path === "/faces")).toBe(false);
  expect(activeNav("/faces")).toBeUndefined();
  expect(crumbs("/nodes")).toEqual([{ label: "Remotes" }]);
  expect(crumbs("/faces")).toEqual([{ label: "Bot faces" }]);
  const el = renderPage(parseHash("#/faces"), { since: "", range: "30d" as const, dataVersion: 0 }) as { type: { name: string } };
  expect(el.type.name).toBe("FacesPage");
  expect(mergeItems("bot faces", [], []).map((i) => i.href)).toContain("#/faces");
});

test("the old #/bots address redirects to the Bot faces gallery", () => {
  const el = renderPage(parseHash("#/bots"), { since: "", range: "30d" as const, dataVersion: 0 }) as { type: { name: string } };
  expect(el.type.name).toBe("FacesRedirect");
});

test("the old Protection tabs activity and decisions redirect to Logs, keeping the range", () => {
  const ctx = { since: "", range: "30d" as const, dataVersion: 0 };
  const to = (hash: string) => {
    const el = renderPage(parseHash(hash), ctx) as { type: { name: string }; props: { params: URLSearchParams } };
    return [el.type.name, logsHrefFromActivity(el.props.params)];
  };
  expect(to("#/policy/activity")).toEqual(["ActivityRedirect", "#/logs"]);
  expect(to("#/policy/decisions")).toEqual(["ActivityRedirect", "#/logs?source=decisions"]);
  expect(to("#/policy/decisions?range=7d")).toEqual(["ActivityRedirect", "#/logs?source=decisions&range=7d"]);
  expect((renderPage(parseHash("#/reminders"), ctx) as { type: { name: string } }).type.name).toBe("RemindersPage");
});

test("the breadcrumb shows on detail pages only (a list page's h1 already names it)", () => {
  for (const p of ["/agents", "/managers", "/analytics", "/logs", "/"]) expect([p, showCrumbs(p)]).toEqual([p, false]);
  for (const p of ["/agents/coder", "/sessions/abc", "/divisions/frontend", "/live", "/memory/proj"]) expect([p, showCrumbs(p)]).toEqual([p, true]);
});

test("the cost note shows on cost pages only", () => {
  for (const p of ["/analytics", "/projects", "/sessions", "/sessions/abc", "/roles"]) expect([p, showsCost(p)]).toEqual([p, true]);
  expect(showsCost("/agents", new URLSearchParams("tab=usage"))).toBe(true);
  for (const p of ["/", "/agents", "/machine", "/logs", "/managers"]) expect([p, showsCost(p)]).toEqual([p, false]);
});

test("Reminders sits in Activity with the bell icon, a due badge and a crumb", () => {
  expect(NAV_GROUPS.find((g) => g.id === "activity")!.items.find((i) => i.path === "/reminders")).toMatchObject({ label: "Reminders", badge: "reminders", icon: NAV_ICON.reminders });
  expect(crumbs("/reminders")).toEqual([{ label: "Reminders" }]);
  expect(showRange("/reminders")).toBe(false);
  expect(showRange("/logs", new URLSearchParams("source=reminders"))).toBe(false);
});

test("Roles has no sidebar row but the palette still finds it", () => {
  expect(mergeItems("roles", [], []).map((i) => i.href)).toContain("#/roles");
});

test("the range picker shows on analytics pages and Logs (notices only)", () => {
  for (const p of ["/analytics", "/projects", "/sessions", "/roles", "/logs"]) expect(showRange(p)).toBe(true);
  expect(showRange("/logs", new URLSearchParams("source=decisions"))).toBe(false);
  expect(showRange("/logs", new URLSearchParams("source=answers"))).toBe(false);
  expect(showRange("/logs", new URLSearchParams("source=x"))).toBe(true);
  expect(showRange("/agents", new URLSearchParams("tab=usage"))).toBe(true);
  expect(showRange("/agents", new URLSearchParams("tab=team"))).toBe(false);
  for (const p of ["/", "/memory", "/agents", "/live", "/managers", "/sessions/abc", "/settings/protection", "/machine"]) expect(showRange(p)).toBe(false);
});

test("detail routes show the parent crumb as a link", () => {
  expect(crumbs("/sessions/abc")).toEqual([{ label: "Sessions", path: "/sessions" }, { label: "abc" }]);
  expect(crumbs("/managers/m-1")).toEqual([{ label: "Managers", path: "/managers" }, { label: "m-1" }]);
  expect(crumbs("/agents/code%20reviewer")).toEqual([{ label: "Agents", path: "/agents" }, { label: "code reviewer" }]);
  expect(crumbs("/settings/protection")).toEqual([{ label: "Settings" }]);
  expect(crumbs("/live")[0]).toEqual({ label: "Managers", path: "/managers" });
  expect(crumbs("/")).toEqual([{ label: "Home" }]);
  expect(crumbs("/roles")).toEqual([{ label: "Agents", path: "/agents" }, { label: "Roles" }]);
  expect(crumbs("/memory/proj")).toEqual([{ label: "Memory", path: "/memory" }, { label: "Notes" }]);
  expect(crumbs("/nope")).toEqual([{ label: "Not found" }]);
});

test("sidebar links keep a non-default range, mark the active link, and use the grouped markup", () => {
  const html = renderToStaticMarkup(createElement(NavGroups, { path: "/sessions", range: "7d" }));
  expect(html).toContain('aria-label="Main"');
  expect(html).toContain('href="#/projects?range=7d"');
  expect(html).toMatch(/<a href="#\/sessions\?range=7d" aria-current="page"/);
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html.match(/<h2/g)).toHaveLength(NAV_GROUPS.length);
  expect(html.match(/<ul aria-labelledby/g)).toHaveLength(NAV_GROUPS.length);
  // The default range stays out of the URL.
  expect(renderToStaticMarkup(createElement(NavGroups, { path: "/", range: "30d" }))).toContain('href="#/projects"');
});

test("rail mode keeps labels for screen readers and turns headings sr-only", () => {
  const html = renderToStaticMarkup(createElement(NavGroups, { path: "/", range: "30d", rail: true }));
  expect(html).toContain('<span class="sr-only">Home</span>');
  expect(html).toMatch(/<h2[^>]*class="sr-only"/);
});

test("breadcrumb links the parent with the range and marks the leaf as the current page", () => {
  const html = renderToStaticMarkup(createElement(Breadcrumb, { path: "/sessions/abc", range: "7d" }));
  expect(html).toContain('aria-label="Breadcrumb"');
  expect(html).toContain('href="#/sessions?range=7d"');
  expect(html).toMatch(/aria-current="page"[^>]*>abc</);
});

test("a division page's trail shows the division's name, not its slug", () => {
  expect(divisionIdOf("/divisions/front%20end")).toBe("front end");
  for (const other of ["/divisions", "/divisions/a/b", "/sessions/a"]) expect(divisionIdOf(other)).toBeNull();
  expect(withName(crumbs("/divisions/frontend"), "Frontend")).toEqual([{ label: "Divisions", path: "/divisions" }, { label: "Frontend" }]);
  expect(withName(crumbs("/divisions/frontend"), null).at(-1)).toEqual({ label: "frontend" }); // until the name is known
});

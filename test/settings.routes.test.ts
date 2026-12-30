import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderPage } from "../src/web/app.routes.tsx";
import { Drawer } from "../src/web/components/shell.drawer.tsx";
import { Sidebar } from "../src/web/components/shell.sidebar.tsx";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { mergeItems } from "../src/web/lib/palette.sources.ts";
import { settingsHref, settingsRedirect } from "../src/web/lib/settings.routes.ts";
import { shellShortcut } from "../src/web/lib/shell.routes.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

// The managers socket (behind the nav badge) reads `location` when first created during render.
const g = globalThis as { location?: unknown };
const hadLocation = g.location !== undefined; // another test file may leave the name behind without a value
beforeAll(() => { if (!hadLocation) g.location = { protocol: "http:", host: "127.0.0.1:5755", hostname: "127.0.0.1", port: "5755", hash: "" }; });
afterEach(closeManagersSocket);
afterAll(() => { if (!hadLocation) delete g.location; });

const ctx = { since: "", range: "30d" as const, dataVersion: 0 };
type El = { type: { name: string }; props: Record<string, unknown> };
const el = (hash: string) => renderPage(parseHash(hash), ctx) as El;
const noop = () => {};

describe("settings routes", () => {
  test("settingsHref names a section and keeps params", () => {
    expect(settingsHref()).toBe("#/settings");
    expect(settingsHref("budget")).toBe("#/settings/budget");
    expect(settingsHref("protection", { focus: "sleep" })).toBe("#/settings/protection?focus=sleep");
  });

  test("#/settings opens General, a known section opens itself, an unknown one is not found", () => {
    expect([el("#/settings").type.name, el("#/settings").props.section]).toEqual(["SettingsPage", "general"]);
    expect(el("#/settings/claude-code?tab=mcp").props).toMatchObject({ section: "claude-code" });
    expect((el("#/settings/claude-code?tab=mcp").props.params as URLSearchParams).get("tab")).toBe("mcp");
    for (const bad of ["#/settings/nope", "#/settings/general/x"]) expect(el(bad).type.name).toBe("NotFoundPage");
  });

  test("old addresses redirect to their section with every param kept", () => {
    const to = (hash: string) => { const { path, params } = parseHash(hash); return settingsRedirect(path, params); };
    expect(to("#/policy")).toBe("#/settings/protection");
    expect(to("#/policy?view=advanced&range=7d")).toBe("#/settings/protection?view=advanced&range=7d");
    expect(to("#/policy?sleep=report")).toBe("#/settings/protection?sleep=report");
    expect(to("#/policy/audit")).toBe("#/settings/protection");
    expect(to("#/managers/budget")).toBe("#/settings/budget");
    expect(to("#/budget?range=7d")).toBe("#/settings/budget?range=7d");
    expect(to("#/protection")).toBe("#/settings/protection");
    expect(to("#/shortcuts")).toBe("#/settings/shortcuts");
    expect(to("#/models?focus=models-check")).toBe("#/settings/models?focus=models-check");
    for (const s of ["general", "notifications", "voice", "system", "claude-code"]) expect(to(`#/${s}`)).toBe(`#/settings/${s}`);
    for (const real of ["#/market", "#/managers", "#/messages", "#/feedback"]) expect(to(real)).toBeNull();
    expect(to("#/settings/access")).toBe("#/settings/system");
    expect(to("#/settings/service?focus=service")).toBe("#/settings/system?focus=service");
    expect(to("#/claude")).toBe("#/settings/claude-code");
    expect(to("#/claude?tab=memory&project=%2Fw%2Fapp")).toBe("#/settings/claude-code?tab=memory&project=%2Fw%2Fapp");
    expect(to("#/market?tab=markets&market=acme")).toBe("#/settings/market?market=acme");
    expect(to("#/settings/claude?tab=mcp")).toBe("#/settings/claude-code?tab=mcp");
    expect(to("#/claude/hooks?project=%2Fw%2Fapp")).toBe("#/settings/claude-code?project=%2Fw%2Fapp&tab=hooks");
    expect(to("#/claude/nope")).toBeNull();
    expect(to("#/brain")).toBe("#/memory");
    expect(to("#/chat?x=1")).toBe("#/workspace?x=1");
    for (const stay of ["#/market", "#/market?tab=installed", "#/managers", "#/claudex", "#/policyx", "#/settings"]) expect([stay, to(stay)]).toEqual([stay, null]);
  });

  test("the shell renders the redirect for each old address; Protection's activity and decisions still go to Logs first", () => {
    expect([el("#/policy?view=advanced").type.name, el("#/policy?view=advanced").props.to]).toEqual(["SettingsRedirect", "#/settings/protection?view=advanced"]);
    expect(el("#/managers/budget").props.to).toBe("#/settings/budget");
    expect(el("#/settings/access").props.to).toBe("#/settings/system");
    expect(el("#/settings/service").type.name).toBe("SettingsRedirect");
    expect(el("#/claude?tab=hooks").props.to).toBe("#/settings/claude-code?tab=hooks");
    expect(el("#/market?tab=markets").props.to).toBe("#/settings/market");
    expect(el("#/market").type.name).toBe("MarketPage");
    for (const h of ["#/policy/activity", "#/policy/decisions?range=7d"]) expect(el(h).type.name).toBe("ActivityRedirect");
  });

  test("the palette finds Settings and the pages that moved into it", () => {
    const hrefs = (q: string) => mergeItems(q, [], []).map((i) => i.href);
    expect(hrefs("settings")).toContain("#/settings");
    expect(hrefs("protection")).toContain("#/settings/protection");
    expect(hrefs("claude code")).toContain("#/settings/claude-code");
  });
});

describe("shortcuts", () => {
  const key = (k: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>>) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
  test("⌘, and Ctrl+, open Settings; ⌘\\ and Ctrl+\\ toggle the sidebar", () => {
    expect(shellShortcut(key(",", { metaKey: true }), null)).toBe("settings");
    expect(shellShortcut(key(",", { ctrlKey: true }), { tagName: "BODY" })).toBe("settings");
    expect(shellShortcut(key("\\", { metaKey: true }), null)).toBe("sidebar");
    expect(shellShortcut(key("\\", { ctrlKey: true }), null)).toBe("sidebar");
  });
  test("never inside a text field, without a modifier, or with Alt/Shift", () => {
    for (const t of [{ tagName: "INPUT" }, { tagName: "TEXTAREA" }, { tagName: "SELECT" }, { tagName: "DIV", isContentEditable: true }]) {
      expect(shellShortcut(key(",", { metaKey: true }), t)).toBeNull();
      expect(shellShortcut(key("\\", { ctrlKey: true }), t)).toBeNull();
    }
    expect(shellShortcut(key(",", {}), null)).toBeNull();
    expect(shellShortcut(key(",", { metaKey: true, altKey: true }), null)).toBeNull();
    expect(shellShortcut(key(",", { metaKey: true, shiftKey: true }), null)).toBeNull();
    expect(shellShortcut(key("k", { metaKey: true }), null)).toBeNull();
  });
});

describe("sidebar", () => {
  const side = (rail: boolean, canToggle = true, path = "/") => renderToStaticMarkup(createElement(Sidebar, { path, range: "30d", rail, canToggle, onToggle: noop, meta: undefined, onSearch: noop }));

  test("Collapse sits at the top beside the logo, before the nav, with its label, state and shortcut", () => {
    const html = side(false);
    const btn = html.indexOf('aria-label="Collapse sidebar"');
    expect(btn).toBeGreaterThan(html.indexOf("claude-manager"));
    expect(btn).toBeLessThan(html.indexOf('aria-label="Main"'));
    expect(html).toMatch(/aria-label="Collapse sidebar" aria-expanded="true" aria-keyshortcuts="Meta\+\\ Control\+\\"/);
    expect(html).toContain('role="tooltip"');
    expect(html).not.toContain(">Collapse<");
  });

  test("collapsed: the logo stays as a Workspace link above the expand button", () => {
    const html = side(true);
    expect(html).toMatch(/aria-label="Expand sidebar" aria-expanded="false"/);
    expect(html.indexOf('aria-label="Expand sidebar"')).toBeLessThan(html.indexOf('aria-label="Main"'));
    expect(html).toContain('aria-label="claude-manager, Workspace"');
    expect(html.indexOf('aria-label="claude-manager, Workspace"')).toBeLessThan(html.indexOf('aria-label="Expand sidebar"'));
  });

  test("too narrow to expand: the logo, no toggle", () => {
    const html = side(true, false);
    expect(html).not.toContain("sidebar\"");
    expect(html).toContain("claude-manager");
  });

  test("Settings is pinned in the footer with the gear, marked current on its sections; no Devices button", () => {
    const html = side(false, true, "/settings/budget");
    const footer = html.slice(html.indexOf("</nav>"));
    expect(footer).toMatch(/<a href="#\/settings" aria-current="page"[^>]*><svg[^>]*lucide-settings/);
    expect(footer).not.toContain("Devices");
    expect(side(false, true, "/")).not.toMatch(/href="#\/settings" aria-current/);
  });

  test("the mobile drawer pins Settings too, as a 44px row", () => {
    const html = renderToStaticMarkup(createElement(Drawer, { open: true, onClose: noop, path: "/", range: "30d", meta: undefined, onSearch: noop }));
    expect(html.slice(html.indexOf("</nav>"))).toMatch(/<a href="#\/settings"[^>]*min-h-11/);
  });
});

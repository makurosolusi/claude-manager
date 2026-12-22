import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SectionTabs } from "../src/web/components/shell.section.tabs.tsx";
import { navLive } from "../src/web/lib/nav.live.ts";
import { activeNav } from "../src/web/lib/shell.routes.ts";
import { parsePresence, PRESENCE_KEY, withWaiting } from "../src/web/lib/use.nav.presence.ts";

const strip = (path: string) => renderToStaticMarkup(createElement(SectionTabs, { path, range: "30d", tick: 0 }));
const read = (f: string) => Bun.file(new URL(`../src/web/${f}`, import.meta.url)).text();

describe("section strip", () => {
  test("Team: a nav of links, the current tab marked, Hire as an action", () => {
    const html = strip("/agents");
    expect(html).toContain('<nav aria-label="Team"');
    expect(html).not.toContain("tablist");
    expect(html).toMatch(/<a href="#\/agents[^"]*" aria-current="page"[^>]*>Agents/);
    expect(html).toContain('href="#/managers');
    expect(html).toContain('href="#/divisions');
    expect(html).toMatch(/href="#\/market[^"]*"[^>]*>Hire</);
  });

  test("Inbox: All comes first and is the current tab on /inbox; Messages is its own tab", () => {
    const html = strip("/inbox");
    expect(html).toContain('<nav aria-label="Inbox"');
    expect(html).toMatch(/<a href="#\/inbox[^"]*" aria-current="page"[^>]*>All/);
    expect(html).toMatch(/href="#\/messages[^"]*"[^>]*>Messages/);
    expect(strip("/messages")).toMatch(/aria-current="page"[^>]*>Messages/);
  });

  test("Inbox: no Feedback tab while this computer's reader is unknown", () => {
    expect(strip("/inbox")).not.toContain(">Feedback");
  });

  test("the Inbox count adds new feedback reports to waiting messages", () => {
    const base = { managers: [], now: 0, browser: 0 };
    expect(navLive({ ...base, messages: 2, feedback: 3 })["/inbox"]).toEqual({ count: 5, word: "waiting", pulse: false });
    expect(navLive({ ...base, feedback: 4 })["/inbox"]?.count).toBe(4);
    expect(navLive({ ...base, feedback: 0 })).not.toHaveProperty("/inbox");
  });

  test("extra paths keep their tab: /live is Managers, /roles is Agents", () => {
    expect(strip("/live")).toMatch(/aria-current="page"[^>]*>Managers/);
    expect(strip("/roles")).toMatch(/aria-current="page"[^>]*>Agents/);
  });

  test("on /market no tab is marked and Hire is", () => {
    const html = strip("/market");
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*>Hire</);
  });

  test("no strip on record pages, untabbed items and Settings", () => {
    for (const p of ["/agents/coder", "/jobs/j1", "/sessions/s1", "/workspace", "/browser", "/logs", "/settings/general", "/nope"]) expect(strip(p)).toBe("");
  });

  test("targets are 44 px below sm and keep a visible focus ring", () => {
    const html = strip("/reminders");
    expect(html).toContain("min-h-11");
    expect(html).toContain("sm:min-h-9");
    expect(html).toContain("focus-visible:outline-2");
    expect(html).toContain("overflow-x-auto");
  });

  test("Devices has Connect a device on both tabs; it opens Contacts, whose one home stays in Inbox", () => {
    for (const path of ["/machine", "/remotes"]) {
      const html = strip(path);
      expect(html).toContain('href="#/contacts?add=1"');
      expect(html).toContain(">Connect a device</a>");
    }
    expect(activeNav("/contacts")).toBe("/inbox");
    expect(strip("/contacts")).not.toContain("Connect a device");
  });

  test("tabs that fill from outside hide only once known empty (none known here: all shown)", () => {
    const html = strip("/machine");
    expect(html).toContain(">Machine<");
    expect(html).toContain(">Remotes<");
  });
});

describe("presence cache", () => {
  test("reads booleans and treats anything else as unknown", () => {
    expect(parsePresence('{"remotes":false,"peers":true,"telegram":"no","x":true}')).toEqual({ remotes: false, peers: true });
    expect(parsePresence('{"feedback":true,"peers":1}')).toEqual({ feedback: true });
    expect(parsePresence("not json")).toEqual({});
    expect(parsePresence(null)).toEqual({});
    expect(parsePresence("null")).toEqual({});
    expect(PRESENCE_KEY).toBe("cm-nav-presence");
  });

  test("messages waiting for review keep Inbox visible", () => {
    expect(withWaiting({ peers: false }, 2)).toEqual({ peers: true });
    expect(withWaiting({ peers: false }, 0)).toEqual({ peers: false });
    expect(withWaiting({}, 0)).toEqual({});
  });
});

describe("shell wiring", () => {
  test("the strip is mounted in the page column, not on the Workspace", async () => {
    const app = await read("app.tsx");
    expect(app).toMatch(/\{!full && <SectionTabs /);
    expect(app).toContain("SHELL_MENU_EVENT");
  });

  test("the Workspace rail's Menu button asks the shell for the drawer", async () => {
    const rail = await read("components/workspace.rail.tsx");
    expect(rail).toContain("dispatchEvent(new Event(SHELL_MENU_EVENT))");
    expect(rail).toContain("lg:hidden");
    expect(await read("components/shell.drawer.tsx")).toContain('SHELL_MENU_EVENT = "shell:menu"');
  });

  test("the sidebar has a Search row, hides empty items and no longer shows the notices badge", async () => {
    const side = await read("components/shell.sidebar.tsx");
    expect(side).toContain("SearchRow");
    expect(side).toContain("itemShown(");
    expect(side).not.toContain("NoticesBadge");
    expect(await Bun.file(new URL("../src/web/components/notices.badge.tsx", import.meta.url)).exists()).toBe(false);
  });
});

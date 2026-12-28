import { describe, expect, test } from "bun:test";
import { createElement, Fragment } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { NavGroups } from "../src/web/components/shell.sidebar.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";
import { Breadcrumb } from "../src/web/components/shell.breadcrumb.tsx";
import { revealCurrent, SectionTabs }from "../src/web/components/shell.section.tabs.tsx";
import { navLive } from "../src/web/lib/nav.live.ts";
import { SECTION_ICON } from "../src/web/lib/icon.map.ts";
import { activeNav, NAV_GROUPS } from "../src/web/lib/shell.routes.ts";
import { parsePresence, PRESENCE_KEY, useNavPresenceValue } from "../src/web/lib/use.nav.presence.ts";

const rawStrip = (path: string) => renderToStaticMarkup(createElement(SectionTabs, { path, range: "30d", tick: 0 }));
/** A label and its unseen bold copy, which holds the bold width. */
const SIZED = /<span class="grid justify-items-center"><span class="col-start-1 row-start-1">([^<]*)<\/span><span aria-hidden="true" class="invisible col-start-1 row-start-1 font-semibold">\1<\/span><\/span>/g;
const ICON = /<svg[^>]*class="lucide lucide-([\w-]+)[^"]*"[^>]*>.*?<\/svg>/g;
/** The strip as it reads: each label once, no icons. */
const strip = (path: string) => rawStrip(path).replace(ICON, "").replace(SIZED, "$1");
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

  test("every tab and the action keep their bold width, the copy hidden from screen readers", () => {
    const sized = [...rawStrip("/agents").matchAll(SIZED)].map((m) => m[1]);
    expect(sized).toEqual(["Managers", "Live sessions", "Work overview", "Agents", "Divisions", "Tools", "Hire"]);
    expect(sized).toHaveLength(rawStrip("/agents").match(/<a /g)!.length);
  });

  test("every tab and action has the icon of its page, hidden from screen readers; no two in one strip are the same", () => {
    const icons = (path: string) => [...rawStrip(path).matchAll(ICON)].map((m) => m[1]);
    expect(icons("/agents")).toEqual(["bot", "radio", "list-checks", "user-cog", "network", "wrench", "store"]);
    expect(icons("/analytics")).toEqual(["layout-dashboard", "folder-git-2", "messages-square"]);
    expect(icons("/reminders")).toEqual(["bell-ring", "timer"]);
    expect(icons("/notes")).toEqual(["notebook-pen", "brain"]);
    expect(icons("/machine")).toEqual(["hard-drive", "server", "cable"]);
    for (const [svg] of rawStrip("/agents").matchAll(ICON)) { expect(svg).toContain('aria-hidden="true"'); expect(svg).toContain("size-4 shrink-0"); }
    for (const item of NAV_GROUPS.flatMap((g) => g.items).filter((i) => i.tabs)) {
      const own = [...item.tabs!, ...(item.action ? [item.action] : [])].map((t) => SECTION_ICON[t.path]);
      expect({ item: item.path, missing: own.includes(undefined), distinct: new Set(own).size }).toEqual({ item: item.path, missing: false, distinct: own.length });
    }
  });

  test("the Inbox is one page: no strip", () => {
    expect(strip("/inbox")).toBe("");
  });

  test("the Inbox badge is what needs the owner and nothing else: feedback has no part in it", async () => {
    const base = { managers: [], now: 0, browser: 0 };
    expect(navLive({ ...base, messages: 2 })["/inbox"]).toEqual({ count: 2, word: "need you", pulse: false });
    expect(navLive({ ...base, messages: 1 })["/inbox"]?.word).toBe("needs you");
    expect(navLive({ ...base, messages: 0 })).not.toHaveProperty("/inbox");
    expect(await read("lib/use.nav.live.ts")).not.toMatch(/feedback/i);
  });

  test("Mouse & keyboard counts one while an agent uses the Mac, and changes no other entry", () => {
    const base = { managers: [], now: 0, browser: 2 };
    const { "/desktop": desktop, ...others } = navLive({ ...base, desktop: true });
    expect(desktop).toEqual({ count: 1, word: "working", pulse: true });
    expect(others).toEqual(navLive(base));
    expect(navLive({ ...base, desktop: false })).not.toHaveProperty("/desktop");
  });

  test("Live sessions and Work overview are tabs of their own; /roles stays on Agents", () => {
    expect(strip("/live")).toMatch(/aria-current="page"[^>]*>Live sessions/);
    expect(strip("/managers/work")).toMatch(/aria-current="page"[^>]*>Work overview/);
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

  test("Devices has Connect a device on both tabs; it opens People in the Inbox, which stays the Inbox's", () => {
    for (const path of ["/machine", "/remotes"]) {
      const html = strip(path);
      expect(html).toContain('href="#/inbox?people=1&amp;add=1"');
      expect(html).toContain(">Connect a device</a>");
    }
    expect(activeNav("/inbox")).toBe("/inbox");
  });

  test("tabs that fill from outside never hide (nothing known yet: all shown)", () => {
    const html = strip("/machine");
    expect(html).toContain(">Machine<");
    expect(html).toContain(">Remotes<");
  });

  test("a computer with no remote keeps the Remotes tab and the same menu as one with a remote", async () => {
    const restore = installTinyDom(), realFetch = globalThis.fetch, realInterval = globalThis.setInterval;
    // The tiny page has no element lists to watch; the strip skips watching without an observer.
    Object.assign(globalThis, { ResizeObserver: undefined });
    // Timers the shell starts live as long as a page does; here the page ends with this test.
    const intervals: ReturnType<typeof setInterval>[] = [];
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => { const id = realInterval(...args); intervals.push(id); return id; }) as typeof setInterval;
    let exists = false;
    globalThis.fetch = (async (url: string) => {
      const path = String(url).split("?")[0];
      if (path === "/api/session") return Response.json({ token: "test-only", readOnly: false });
      if (path === "/api/nodes") return Response.json({ nodes: exists ? [{ name: "box" }] : [] });
      if (path === "/api/feedback") return Response.json({ reader: { via: exists ? "token" : null } });
      return Response.json({ items: [], requests: [] });
    }) as typeof fetch;
    const Facts = () => createElement("output", null, JSON.stringify(useNavPresenceValue()));
    const box = tinyBox(), root = createRoot(box);
    const draw = async (path: string, tick: number) => {
      flushSync(() => root.render(createElement(Fragment, null,
        createElement(NavGroups, { path, range: "30d", tick }),
        createElement(SectionTabs, { path, range: "30d", tick }),
        createElement(Facts))));
      await new Promise((r) => setTimeout(r, 60));
      const html = markupOf(box);
      const links = (part: string) => [...part.matchAll(/<A [^>]*href="([^"]*)"/g)].map((m) => m[1]);
      const at = html.indexOf('<NAV aria-label="Devices"');
      return { html, menu: links(html.slice(0, at)), tabs: links(html.slice(at)), current: html.slice(at).match(/<A aria-current="page"[^>]*href="([^"]*)"/)?.[1] };
    };
    try {
      const tabs = ["#/machine", "#/remotes", "#/inbox?people=1&add=1"];
      const bare = await draw("/machine", 1);
      expect(bare.html).toContain('{"remotes":false,"feedback":false}');
      expect([bare.tabs, bare.current]).toEqual([tabs, "#/machine"]);
      const onRemotes = await draw("/remotes", 1);
      expect([onRemotes.tabs, onRemotes.current]).toEqual([tabs, "#/remotes"]);
      exists = true;
      const full = await draw("/machine", 2);
      expect(full.html).toContain('{"remotes":true,"feedback":true}');
      expect([full.tabs, full.menu]).toEqual([tabs, bare.menu]);
      expect((await draw("/remotes", 2)).tabs).toEqual(tabs);
    } finally {
      root.unmount();
      await new Promise((r) => setTimeout(r, 100)); // React's last scheduled work still reads `window`
      intervals.forEach(clearInterval); globalThis.setInterval = realInterval;
      closeManagersSocket(); restore(); globalThis.fetch = realFetch; resetSession();
    }
  });
});

describe("current tab in sight", () => {
  const after = (left: number, right: number, scrollLeft = 0) => {
    const link = { getBoundingClientRect: () => ({ left, right }) };
    const el = { scrollLeft, getBoundingClientRect: () => ({ left: 16, right: 336 }), querySelector: () => link };
    revealCurrent(el as unknown as HTMLElement);
    return el.scrollLeft;
  };
  test("a link cut off on either side is scrolled to; one in view stays put", () => {
    expect(after(340, 400)).toBe(64); // Hire past the right edge of a 320 px phone
    expect(after(-20, 40, 100)).toBe(64);
    expect(after(100, 160, 30)).toBe(30);
  });
  test("no current link: nothing moves", () => {
    const el = { scrollLeft: 7, querySelector: () => null };
    revealCurrent(el as unknown as HTMLElement);
    expect(el.scrollLeft).toBe(7);
  });
});

describe("presence cache", () => {
  test("reads booleans and treats anything else as unknown", () => {
    expect(parsePresence('{"remotes":false,"feedback":"no","peers":true}')).toEqual({ remotes: false }); // peers: an older build's key
    expect(parsePresence('{"feedback":true,"remotes":1}')).toEqual({ feedback: true });
    expect(parsePresence("not json")).toEqual({});
    expect(parsePresence(null)).toEqual({});
    expect(parsePresence("null")).toEqual({});
    expect(PRESENCE_KEY).toBe("cm-nav-presence");
  });
});

describe("phone top bar", () => {
  test("a page name with too little room is not drawn on phones, and stays read out", () => {
    const out = renderToStaticMarkup(createElement(Breadcrumb, { path: "/usage", range: "30d" }));
    expect(out).toContain('class="@container min-w-0 flex-1"');
    expect(out).toMatch(/aria-current="page"[^>]*class="[^"]*max-sm:@max-\[4rem\]:sr-only/);
  });
});

describe("shell wiring", () => {
  test("the strip is mounted in the page column, not on the Workspace", async () => {
    const app = await read("app.tsx");
    expect(app).toMatch(/\{!full && <SectionTabs /);
    expect(app).toMatch(/\{!full && !fill && <PageFooter /); // the Inbox fills the window: a footer would push the page into scrolling
    expect(app).toContain("SHELL_MENU_EVENT");
  });

  test("the Workspace rail's Menu button asks the shell for the drawer", async () => {
    const rail = await read("components/workspace.rail.tsx");
    expect(rail).toContain("dispatchEvent(new Event(SHELL_MENU_EVENT))");
    expect(rail).toContain("{!wide && <RailFoot "); // under 1024 px only
    expect(await read("components/shell.drawer.tsx")).toContain('SHELL_MENU_EVENT = "shell:menu"');
  });

  test("the sidebar has a Search row, shows every item while reading the facts, and no longer shows the notices badge", async () => {
    const side = await read("components/shell.sidebar.tsx");
    expect(side).toContain("SearchRow");
    expect(side).toContain("{NAV_GROUPS.map(");
    expect(side).toContain("useNavPresence(tick ?? 0)");
    expect(side).not.toContain("NoticesBadge");
    expect(await Bun.file(new URL("../src/web/components/notices.badge.tsx", import.meta.url)).exists()).toBe(false);
  });
});

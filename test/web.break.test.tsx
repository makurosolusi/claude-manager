// T-1101: short videos in a window beside the chat. Every window here is a fake one: nothing opens.
import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BreakMenu } from "../src/web/components/break.button.tsx";
import { breakLayout, breakState, endBreak, hideBreak, lastBreak, openBreak, SITES, showBreak, type BreakWindow } from "../src/web/lib/break.window.ts";

const SCREEN = { left: 0, top: 25, width: 1440, height: 875 };
const OLD = ["resize 1200x800", "move 100,60"];

interface Video { opener: unknown; location: { replace: (url: string) => void } }

function fake(over: { blocked?: boolean } = {}) {
  const log: string[] = [];
  const videos: Video[] = [];
  const store = new Map<string, string>();
  const win: BreakWindow = {
    screen: { availLeft: SCREEN.left, availTop: SCREEN.top, availWidth: SCREEN.width, availHeight: SCREEN.height },
    screenX: 100, screenY: 60, outerWidth: 1200, outerHeight: 800,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
    open: (url, name, features) => {
      log.push(`open ${url} ${name} ${features}`);
      if (over.blocked) return null;
      const video: Video = { opener: "the dashboard", location: { replace: (to) => void log.push(`goto ${to} opener=${String(video.opener)}`) } };
      videos.push(video);
      return video;
    },
    resizeTo: (w, h) => void log.push(`resize ${w}x${h}`),
    moveTo: (x, y) => void log.push(`move ${x},${y}`),
  };
  return { win, log, videos, store };
}

let last: ReturnType<typeof fake> | undefined;
const rig = (over?: Parameters<typeof fake>[0]) => (last = fake(over));
afterEach(() => { if (last) endBreak(last.win); });

describe("layout", () => {
  test("beside: 480 wide, full height, at the right edge; the chat takes the rest", () => {
    expect(breakLayout(SCREEN, "beside")).toEqual({ chat: { left: 0, top: 25, width: 960, height: 875 }, video: { left: 960, top: 25, width: 480, height: 875 } });
  });
  test("small: 360x640 bottom right, the chat ending beside it", () => {
    expect(breakLayout(SCREEN, "small")).toEqual({ chat: { left: 0, top: 25, width: 1080, height: 875 }, video: { left: 1080, top: 260, width: 360, height: 640 } });
  });
  test("a second screen keeps its offset, a low screen its height", () => {
    expect(breakLayout({ left: -1280, top: 0, width: 1280, height: 600 }, "small").video).toEqual({ left: -360, top: 0, width: 360, height: 600 });
  });
  test("the sites are fixed addresses over https", () => {
    expect(Object.keys(SITES)).toEqual(["youtube", "tiktok", "instagram", "facebook"]);
    for (const s of Object.values(SITES)) expect(s.url).toStartWith("https://www.");
  });
});

describe("in an app window", () => {
  test("the popup is asked first, inside the click; then the dashboard makes room, size before place", () => {
    const { win, log, store } = rig();
    expect(openBreak("tiktok", "beside", true, win)).toBe(true);
    expect(log).toEqual(["open about:blank _blank popup,left=960,top=25,width=480,height=875", `goto ${SITES.tiktok.url} opener=null`, "resize 960x875", "move 0,25"]);
    expect(lastBreak(win)).toEqual({ site: "tiktok", mode: "beside" });
    expect(breakState()).toEqual({ site: "tiktok", mode: "beside", hidden: false });
  });

  test("a blocked popup changes nothing", () => {
    const { win, log, store } = rig({ blocked: true });
    const warned: unknown[] = [];
    const warn = console.warn;
    console.warn = (m: unknown) => void warned.push(m);
    try { expect(openBreak("youtube", "beside", false, win)).toBe(false); } finally { console.warn = warn; }
    expect(String(warned[0])).toContain("blocked");
    expect(log).toHaveLength(1);
    expect(store.size).toBe(0);
    expect(breakState()).toBeNull();
  });

  test("hide widens over the video, show narrows again, end gives the old bounds back, size before place", () => {
    const { win, log, videos } = rig();
    openBreak("tiktok", "beside", true, win);
    log.length = 0;
    hideBreak(win);
    expect(log).toEqual(["resize 1340x875", "move 100,25"]);
    expect(breakState()?.hidden).toBe(true);
    log.length = 0;
    showBreak(win);
    expect(log).toEqual(["resize 960x875", "move 0,25"]);
    log.length = 0;
    endBreak(win);
    expect(log).toEqual(OLD);
    expect(videos).toHaveLength(1);
    expect(breakState()).toBeNull();
  });

  test("no site keeps a way back to the dashboard: the opener is cut before the window goes there", () => {
    for (const site of Object.keys(SITES) as (keyof typeof SITES)[]) {
      const { win, log, videos } = rig();
      openBreak(site, "beside", true, win);
      expect(log[1]).toBe(`goto ${SITES[site].url} opener=null`);
      expect(videos[0]!.opener).toBeNull();
      endBreak(win);
    }
  });

  test("another pick opens a new window, never a reused name, and keeps the very first bounds", () => {
    const { win, log, videos } = rig();
    openBreak("tiktok", "beside", true, win);
    win.outerWidth = 960;
    openBreak("youtube", "small", true, win);
    expect(videos).toHaveLength(2);
    expect(log.filter((l) => l.startsWith("open about:blank _blank "))).toHaveLength(2);
    log.length = 0;
    endBreak(win);
    expect(log).toEqual(OLD);
  });
});

describe("in a tab", () => {
  test("one window, the video, 480 wide at the right edge; the tab stays and nothing is asked of the server", () => {
    const { win, log, videos, store } = rig();
    const real = globalThis.fetch;
    const fetched: unknown[] = [];
    globalThis.fetch = ((url: unknown) => (fetched.push(url), Promise.resolve(new Response()))) as typeof fetch;
    try { expect(openBreak("facebook", "small", false, win)).toBe(true); } finally { globalThis.fetch = real; }
    expect(log).toEqual(["open about:blank _blank popup,left=960,top=25,width=480,height=875", `goto ${SITES.facebook.url} opener=null`]);
    expect(videos).toHaveLength(1);
    expect(fetched).toEqual([]);
    expect([...store.keys()]).toEqual(["cm-break-last"]);
    expect(lastBreak(win)).toEqual({ site: "facebook", mode: "small" });
  });
});

describe("the menu", () => {
  const menu = (state: Parameters<typeof BreakMenu>[0]["state"], app = true) => renderToStaticMarkup(createElement(BreakMenu, { app, state, mode: "beside", onSite: () => {}, onMode: () => {}, onEnd: () => {} }));
  const open = { site: "tiktok", mode: "beside", hidden: false } as const;
  test("four sites, the two places; End and the line about the earlier window only when they apply", () => {
    const idle = menu(null);
    for (const word of ["YouTube Shorts", "TikTok", "Instagram", "Facebook", "Beside the chat", "Small window"]) expect(idle).toContain(word);
    expect(idle).not.toContain("Done");
    expect(idle).not.toContain("stays open");
    expect(menu(open)).toContain("Done");
    expect(menu(open)).toContain("The earlier window stays open until you close it.");
  });
  test("in a tab only the sites: no place to choose, nothing to end", () => {
    const tab = menu(open, false);
    for (const word of ["YouTube Shorts", "TikTok", "Instagram", "Facebook"]) expect(tab).toContain(word);
    for (const word of ["Beside the chat", "Small window", "Done", "stays open"]) expect(tab).not.toContain(word);
  });
});

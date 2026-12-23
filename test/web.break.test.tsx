// T-1101: short videos in a window beside the chat. Every window here is a fake one: nothing opens.
import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BreakMenu } from "../src/web/components/break.button.tsx";
import { breakLayout, breakState, endBreak, hideBreak, lastBreak, openBreak, SITES, showBreak, syncBreak, takeRoom, type BreakWindow } from "../src/web/lib/break.window.ts";

const SCREEN = { left: 0, top: 25, width: 1440, height: 875 };
const OLD = ["resize 1200x800", "move 100,60"];

interface Video { closed: boolean; calls: string[]; close: () => void; focus: () => void }

function fake(over: { blocked?: boolean } = {}) {
  const log: string[] = [];
  const videos: Video[] = [];
  const store = new Map<string, string>();
  const timers = new Set<() => void>();
  const win: BreakWindow = {
    screen: { availLeft: SCREEN.left, availTop: SCREEN.top, availWidth: SCREEN.width, availHeight: SCREEN.height },
    screenX: 100, screenY: 60, outerWidth: 1200, outerHeight: 800,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
    open: (url, name, features) => {
      log.push(`open ${url} ${name} ${features}`);
      if (over.blocked) return null;
      const calls: string[] = [];
      const video: Video = { closed: false, calls, close: () => { calls.push("close"); video.closed = true; }, focus: () => void calls.push("focus") };
      videos.push(video);
      return video;
    },
    resizeTo: (w, h) => void log.push(`resize ${w}x${h}`),
    moveTo: (x, y) => void log.push(`move ${x},${y}`),
    setInterval: (fn) => { timers.add(fn); return fn as never; },
    clearInterval: (fn) => void timers.delete(fn as never),
  };
  const posts: string[] = [];
  const opts = (app: boolean, local = true, fail = false) => ({ app, local, post: async () => { posts.push(store.get("cm-break-room") ?? "no room"); if (fail) throw new Error("501"); } });
  return { win, log, videos, store, timers, posts, opts };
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
    const { win, log, store, posts, opts } = rig();
    expect(openBreak("tiktok", "beside", opts(true), win)).toBe(true);
    expect(log).toEqual([`open ${SITES.tiktok.url} _blank popup,left=960,top=25,width=480,height=875`, "resize 960x875", "move 0,25"]);
    expect(posts).toEqual([]);
    expect(store.has("cm-break-room")).toBe(false);
    expect(lastBreak(win)).toEqual({ site: "tiktok", mode: "beside" });
    expect(breakState()).toEqual({ site: "tiktok", mode: "beside", hidden: false, linked: true });
  });

  test("a blocked popup changes nothing", () => {
    const { win, log, store, posts, opts } = rig({ blocked: true });
    const warned: unknown[] = [];
    const warn = console.warn;
    console.warn = (m: unknown) => void warned.push(m);
    try { expect(openBreak("youtube", "beside", opts(false), win)).toBe(false); } finally { console.warn = warn; }
    expect(String(warned[0])).toContain("blocked");
    expect(log).toHaveLength(1);
    expect(store.size).toBe(0);
    expect(posts).toEqual([]);
    expect(breakState()).toBeNull();
  });

  test("hide widens over the video, show narrows again, end gives the old bounds back, size before place", () => {
    const { win, log, videos, opts } = rig();
    openBreak("tiktok", "beside", opts(true), win);
    log.length = 0;
    hideBreak(win);
    expect(log).toEqual(["resize 1340x875", "move 100,25"]);
    expect(breakState()?.hidden).toBe(true);
    log.length = 0;
    showBreak(win);
    expect(log).toEqual(["resize 960x875", "move 0,25"]);
    expect(videos[0]!.calls).toEqual(["focus"]);
    log.length = 0;
    endBreak(win);
    expect(log).toEqual(OLD);
    expect(videos[0]!.calls).toContain("close");
    expect(breakState()).toBeNull();
  });

  test("a cut link (closed reads true) is never trusted: no restore, no close, no reuse", () => {
    const { win, log, videos, timers, opts } = rig();
    openBreak("youtube", "beside", opts(true), win);
    videos[0]!.closed = true;
    log.length = 0;
    syncBreak(win);
    expect(log).toEqual([]);
    expect(timers.size).toBe(0);
    expect(breakState()).toEqual({ site: "youtube", mode: "beside", hidden: false, linked: false });
    hideBreak(win);
    showBreak(win);
    expect(log.filter((l) => l.startsWith("open"))).toEqual([]);
    openBreak("instagram", "beside", opts(true), win);
    expect(videos[0]!.calls).toEqual([]);
    expect(log.at(-3)).toContain(" _blank ");
  });

  test("another pick closes a TikTok window and keeps the very first bounds", () => {
    const { win, log, videos, opts } = rig();
    openBreak("tiktok", "beside", opts(true), win);
    win.outerWidth = 960;
    openBreak("tiktok", "small", opts(true), win);
    expect(videos[0]!.calls).toEqual(["close"]);
    log.length = 0;
    endBreak(win);
    expect(log).toEqual(OLD);
  });

  test("TikTok closed with its own x: the old width comes back by itself", () => {
    const { win, log, videos, timers, opts } = rig();
    openBreak("tiktok", "beside", opts(true), win);
    log.length = 0;
    for (const tick of timers) tick();
    expect(log).toEqual([]);
    videos[0]!.closed = true;
    for (const tick of [...timers]) tick();
    expect(log).toEqual(OLD);
    expect(breakState()).toBeNull();
    expect(timers.size).toBe(0);
  });
});

describe("in a tab", () => {
  test("the video opens, the room is written and the server asked; the tab itself is not resized", async () => {
    const { win, log, posts, opts } = rig();
    openBreak("facebook", "small", opts(false), win);
    await Bun.sleep(0);
    expect(log).toHaveLength(1);
    expect(posts.map((p) => JSON.parse(p).mode)).toEqual(["small"]);
  });

  test("a failing server leaves the video open and no room behind", async () => {
    const { win, store, opts } = rig();
    const warned: unknown[] = [];
    const warn = console.warn;
    console.warn = (m: unknown) => void warned.push(m);
    try {
      expect(openBreak("youtube", "beside", opts(false, true, true), win)).toBe(true);
      await Bun.sleep(0);
    } finally {
      console.warn = warn;
    }
    expect(store.has("cm-break-room")).toBe(false);
    expect(String(warned[0])).toContain("501");
  });

  test("on another computer's screen the server is not asked", () => {
    const { win, store, posts, opts } = rig();
    openBreak("youtube", "beside", opts(false, false), win);
    expect(posts).toEqual([]);
    expect(store.has("cm-break-room")).toBe(false);
  });
});

describe("the app window that was opened for a tab", () => {
  test("makes room once for a fresh key", () => {
    const { win, log, store } = rig();
    store.set("cm-break-last", JSON.stringify({ site: "youtube", mode: "small" }));
    store.set("cm-break-room", JSON.stringify({ at: Date.now(), mode: "small" }));
    takeRoom(win);
    expect(log).toEqual(["resize 1080x875", "move 0,25"]);
    expect(breakState()).toEqual({ site: "youtube", mode: "small", hidden: false, linked: false });
    expect(store.has("cm-break-room")).toBe(false);
  });
  test("ignores a stale or unreadable key", () => {
    const { win, log, store } = rig();
    store.set("cm-break-last", JSON.stringify({ site: "youtube", mode: "small" }));
    store.set("cm-break-room", JSON.stringify({ at: Date.now() - 11_000, mode: "small" }));
    takeRoom(win);
    store.set("cm-break-room", "{");
    const warn = console.warn;
    console.warn = () => {};
    try { takeRoom(win); } finally { console.warn = warn; }
    expect(log).toEqual([]);
    expect(breakState()).toBeNull();
  });
});

describe("the menu", () => {
  const menu = (state: Parameters<typeof BreakMenu>[0]["state"]) => renderToStaticMarkup(createElement(BreakMenu, { state, mode: "beside", onSite: () => {}, onMode: () => {}, onEnd: () => {} }));
  test("four sites, the two places; End and the line about the earlier window only when they apply", () => {
    const idle = menu(null);
    for (const word of ["YouTube Shorts", "TikTok", "Instagram", "Facebook", "Beside the chat", "Small window"]) expect(idle).toContain(word);
    expect(idle).not.toContain("Done");
    expect(idle).not.toContain("stays open");
    expect(menu({ site: "tiktok", mode: "beside", hidden: false, linked: true })).not.toContain("stays open");
    const cut = menu({ site: "youtube", mode: "beside", hidden: false, linked: false });
    expect(cut).toContain("Done");
    expect(cut).toContain("The earlier window stays open until you close it.");
  });
});

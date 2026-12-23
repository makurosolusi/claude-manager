// T-1169: the video in the right-hand panel. The server and the window are fakes: nothing opens and nothing plays.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VideoBody } from "../src/web/components/video.widget.tsx";
import { BreakMenu, playVideo } from "../src/web/components/break.button.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { endBreak, lastBreak } from "../src/web/lib/break.window.ts";
import { sessionsOf } from "../src/web/lib/browser.view.ts";
import { orderCards } from "../src/web/lib/workspace.dock.order.ts";
import { actVideo, closeVideo, findVideo, hideVideo, onVideoShow, openVideo, resetVideo, videoEnded, videoState, type VideoState } from "../src/web/lib/video.widget.ts";

const real = { fetch: globalThis.fetch, window: globalThis.window, localStorage: globalThis.localStorage, warn: console.warn };
let asked: string[] = [];
let opened: string[] = [];
let down = false;
let running: { id: string; site: string } | null = null;

beforeEach(() => {
  asked = [];
  opened = [];
  down = false;
  running = null;
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  globalThis.localStorage = storage as unknown as Storage;
  resetSession();
  globalThis.window = {
    screen: { availLeft: 0, availTop: 0, availWidth: 1440, availHeight: 900 }, screenX: 0, screenY: 0, outerWidth: 1200, outerHeight: 800, localStorage: storage,
    open: (_url: string, _name: string, features: string) => (opened.push(features), { opener: null, location: { replace: () => {} } }),
    resizeTo: () => {}, moveTo: () => {},
  } as unknown as Window & typeof globalThis;
  console.warn = () => {};
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ token: "t", write: true });
    const method = init?.method ?? "GET";
    asked.push(`${method} ${url}${init?.body ? ` ${String(init.body)}` : ""}`);
    if (down) return Response.json({ error: "no browser" }, { status: 500 });
    if (method === "GET") return Response.json(running);
    if (url.endsWith("/video")) return Response.json({ id: "v1", site: (JSON.parse(String(init!.body)) as { site: string }).site });
    return Response.json({ ok: true });
  }) as typeof fetch;
});
afterEach(() => {
  endBreak();
  resetVideo();
  Object.assign(globalThis, { fetch: real.fetch, window: real.window, localStorage: real.localStorage });
  console.warn = real.warn;
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const html = (over: Partial<VideoState> = {}, hostname = "127.0.0.1") => renderToStaticMarkup(createElement(VideoBody, { video: { ...videoState(), ...over }, hostname }));

describe("opening", () => {
  test("starts the site, asks the panel to show it and opens no window", async () => {
    let shown = 0;
    onVideoShow(() => shown++);
    playVideo("tiktok", "panel", false);
    await tick();
    expect(asked).toEqual([`POST /api/browser/video {"site":"tiktok"}`]);
    expect(videoState()).toMatchObject({ id: "v1", site: "tiktok", loading: false, asked: true });
    expect([shown, opened.length]).toEqual([1, 0]);
    expect(lastBreak()).toEqual({ site: "tiktok", mode: "panel" });
  });

  test("switching the site asks for the other one", async () => {
    await openVideo("tiktok");
    await openVideo("youtube");
    expect(videoState().site).toBe("youtube");
    expect(asked.at(-1)).toBe(`POST /api/browser/video {"site":"youtube"}`);
  });

  test("a reload finds the running video without opening the panel", async () => {
    running = { id: "v9", site: "facebook" };
    let shown = 0;
    onVideoShow(() => shown++);
    await findVideo();
    expect(videoState()).toMatchObject({ id: "v9", site: "facebook", asked: false });
    expect(shown).toBe(0);
  });

  test("nothing running: no widget", async () => {
    await findVideo();
    expect(videoState().site).toBeNull();
    expect(html()).toBe("");
  });

  test("a failure says one sentence, and Try again starts it", async () => {
    down = true;
    await openVideo("instagram");
    expect(html()).toContain("The video did not respond.");
    expect(html()).toContain("Try again");
    down = false;
    videoState().fail!.retry();
    await tick();
    expect(videoState()).toMatchObject({ id: "v1", fail: null });
  });

  test("a session that ended offers to start again", async () => {
    await openVideo("tiktok");
    videoEnded("v1");
    expect(videoState().id).toBeNull();
    videoState().fail!.retry();
    await tick();
    expect(videoState().id).toBe("v1");
  });
});

describe("controls", () => {
  test("hide pauses, show plays, next and previous step", async () => {
    await openVideo("tiktok");
    asked = [];
    await hideVideo(true);
    expect(videoState().hidden).toBe(true);
    expect(html()).toContain("The video is hidden and paused.");
    expect(html()).not.toContain("aspect-[500/890]");
    await hideVideo(false);
    await actVideo("next");
    await actVideo("prev");
    expect(asked).toEqual(["pause", "play", "next", "prev"].map((a) => `POST /api/browser/video/act {"act":"${a}"}`));
  });

  test("every control has a name; the picture is a phone shape", async () => {
    await openVideo("tiktok");
    const out = html();
    for (const name of ["TikTok", "YouTube", "Instagram", "Facebook", "Previous video", "Next video", "Hide and pause", "Open in a small window", "Close video", "aspect-[500/890]"]) expect(out).toContain(name);
    expect(out).not.toContain("computer that runs");
    expect(html({}, "192.168.1.5")).toContain("The sound comes from the computer that runs claude-manager.");
  });

  test("close ends the session and takes the widget away", async () => {
    await openVideo("tiktok");
    await closeVideo();
    expect(asked.at(-1)).toBe("DELETE /api/browser/sessions/v1");
    expect(videoState().site).toBeNull();
  });
});

describe("small window", () => {
  test("in a tab exactly one window, and the panel's video pauses", async () => {
    await openVideo("tiktok");
    asked = [];
    playVideo("tiktok", "small", false);
    await tick();
    expect(opened).toEqual(["popup,left=960,top=0,width=480,height=900"]);
    expect(videoState().hidden).toBe(true);
    expect(asked).toEqual([`POST /api/browser/video/act {"act":"pause"}`]);
    expect(lastBreak()).toEqual({ site: "tiktok", mode: "small" });
  });

  test("with no chat on the page the panel choice opens the window and stays chosen", () => {
    playVideo("youtube", "panel", false);
    expect(opened).toHaveLength(1);
    expect(asked).toEqual([]);
    expect(lastBreak()).toEqual({ site: "youtube", mode: "panel" });
  });

  test("an old remembered beside counts as the panel", () => {
    localStorage.setItem("cm-break-last", JSON.stringify({ site: "tiktok", mode: "beside" }));
    expect(lastBreak()).toEqual({ site: "tiktok", mode: "panel" });
  });

  test("the menu in a tab offers both places", () => {
    const out = renderToStaticMarkup(createElement(BreakMenu, { site: null, mode: "panel", ending: false, onSite: () => {}, onMode: () => {}, onEnd: () => {} }));
    expect(out).toContain("In this panel");
    expect(out).toContain("Small window");
    expect(out).not.toContain("Done");
  });
});

describe("the rest of the dashboard", () => {
  test("the video's session is not listed or counted as a browser", () => {
    expect(sessionsOf({ sessions: [{ id: "a" }, { id: "v1", video: true }] }).map((s) => s.id)).toEqual(["a"]);
  });

  test("the widget starts at the top, also over a saved order; once placed it stays", () => {
    expect(orderCards(["work", "needs"]).slice(0, 3)).toEqual(["video", "work", "needs"]);
    expect(orderCards(["needs", "video"]).slice(0, 3)).toEqual(["needs", "since", "video"]);
  });
});

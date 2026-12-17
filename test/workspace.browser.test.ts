import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { PANEL_TABS } from "../src/web/components/workspace.panel.tabbar.tsx";
import { fitsPage } from "../src/web/components/browser.canvas.tsx";
import { clampPanelWidth, maxedWidth, MAXED_CHAT_PX, PANEL_MIN_PX } from "../src/web/components/workspace.split.tsx";
import { BrowserFeed } from "../src/web/lib/use.browser.feed.ts";
import { FOLLOW_HOLD_MS, PANEL_FPS, SOURCE_KEY, browserAlert, popOutHash, readSource, saveSource, scopedSessions, sessionKeyDir, sessionOfChat, stepSession, viewedSession } from "../src/web/lib/workspace.browser.ts";
import { PANEL_TAB_ORDER, tabForAltKey } from "../src/web/lib/workspace.panel.ts";
import type { BrowserSession } from "../src/web/lib/browser.view.ts";

// test-only fixtures
const session = (id: string, chat: string | null, createdAt: number, extra: Partial<BrowserSession> = {}) =>
  ({ id, chat, createdAt, owner: { agent: "coder", task: "t", callerId: null }, startedBy: "agent", control: "agent", url: "", ...extra }) as unknown as BrowserSession;
const key = (code: string, extra: object = {}) => ({ altKey: true, metaKey: false, ctrlKey: false, shiftKey: false, code, ...extra });

describe("the Browser tab", () => {
  test("the Preview tab is labelled Browser, keeps its id and Alt+5", () => {
    const tab = PANEL_TABS.find((t) => t.id === "preview")!;
    expect(tab.label).toBe("Browser");
    expect(tab.hint).toBe("Alt+5");
    expect(tabForAltKey(key("Digit5"))).toBe("preview");
    expect(PANEL_TAB_ORDER[4]).toBe("preview");
  });
});

describe("source switch", () => {
  const store = new Map<string, string>();
  const real = globalThis.localStorage;
  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
  });
  afterEach(() => Object.defineProperty(globalThis, "localStorage", { configurable: true, value: real }));

  test("My app until the owner picks the agent, and the pick is kept", () => {
    expect(readSource()).toBe("app");
    saveSource("agent");
    expect(store.get(SOURCE_KEY)).toBe("agent");
    expect(readSource()).toBe("agent");
    saveSource("app");
    expect(readSource()).toBe("app");
  });

  test("a stored garbage value reads as My app", () => {
    store.set(SOURCE_KEY, "x");
    expect(readSource()).toBe("app");
  });
});

describe("follow and the switcher", () => {
  const all = [session("a", "chat-1", 10), session("b", "chat-2", 20), session("c", "chat-1", 30)];
  const base = { sessions: all, chat: "chat-1", follow: true, picked: null, current: null, switchedAt: 0, now: 100_000 };

  test("this chat's sessions are listed first, newest first", () => {
    expect(scopedSessions(all, "chat-1").map((s) => s.id)).toEqual(["c", "a", "b"]);
    expect(sessionOfChat(all, "chat-1")?.id).toBe("c");
    expect(sessionOfChat(all, "chat-9")).toBeNull();
    expect(sessionOfChat(all, null)).toBeNull();
  });

  test("follow picks the session of this chat through its chat field", () => {
    expect(viewedSession(base)).toBe("c");
    expect(viewedSession({ ...base, chat: "chat-2" })).toBe("b");
  });

  test("follow does not flip back and forth inside the hold, and moves on after it", () => {
    const busy = { ...base, current: "a", switchedAt: 100_000 - FOLLOW_HOLD_MS + 1 };
    expect(viewedSession(busy)).toBe("a");
    expect(viewedSession({ ...busy, now: busy.now + 1 })).toBe("c");
  });

  test("a session that vanished is left at once, even inside the hold", () => {
    expect(viewedSession({ ...base, current: "gone", switchedAt: 99_999 })).toBe("c");
  });

  test("a chat without a session keeps what is shown, else the first listed", () => {
    expect(viewedSession({ ...base, chat: "chat-9", current: "b" })).toBe("b");
    expect(viewedSession({ ...base, chat: "chat-9" })).toBe("c");
  });

  test("without follow the owner's pick stays, and a gone pick falls back to the first", () => {
    expect(viewedSession({ ...base, follow: false, picked: "b" })).toBe("b");
    expect(viewedSession({ ...base, follow: false, picked: "zzz" })).toBe("c");
    expect(viewedSession({ ...base, sessions: [] })).toBeNull();
  });

  test("the keys step through the list and wrap", () => {
    const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(stepSession(list, "a", 1)).toBe("b");
    expect(stepSession(list, "c", 1)).toBe("a");
    expect(stepSession(list, "a", -1)).toBe("c");
    expect(stepSession(list, null, 1)).toBe("a");
    expect(stepSession(list, null, -1)).toBe("c");
    expect(stepSession([], "a", 1)).toBeNull();
    expect(sessionKeyDir(key("BracketRight"))).toBe(1);
    expect(sessionKeyDir(key("BracketLeft"))).toBe(-1);
    expect(sessionKeyDir(key("BracketLeft", { shiftKey: true }))).toBeNull();
    expect(sessionKeyDir(key("BracketLeft", { altKey: false }))).toBeNull();
  });

  test("the tab's marker comes from page errors and failed requests only", () => {
    expect(browserAlert([{ anomalies: ["errors"] }])).toBe(true);
    expect(browserAlert([{ anomalies: ["network"] }])).toBe(true);
    expect(browserAlert([{ anomalies: ["loop", "idle", "blank"] }, { anomalies: [] }, {}])).toBe(false);
  });

  test("pop-out opens the Browser page on that session with pop=1", () => {
    expect(popOutHash("b 1")).toBe("#/browser?session=b%201&pop=1");
  });
});

describe("splitter bounds", () => {
  test("a dragged width stays between the minimum and what leaves the chat its room", () => {
    expect(clampPanelWidth(100, 1200)).toBe(PANEL_MIN_PX);
    expect(clampPanelWidth(5000, 1200)).toBe(800);
    expect(clampPanelWidth(500, 1200)).toBe(500);
    expect(clampPanelWidth(500, 600)).toBe(PANEL_MIN_PX);
  });
  test("maximized leaves the chat a strip", () => {
    expect(maxedWidth()).toBe(`calc(100% - ${MAXED_CHAT_PX}px)`);
  });
});

describe("taking control", () => {
  test("keeps the agent's page size unless Fit page to view is on", () => {
    expect(fitsPage("stage", true, false)).toBe(false);
    expect(fitsPage("stage", true, true)).toBe(true);
    expect(fitsPage("stage", false, true)).toBe(false);
    expect(fitsPage("thumb", true, true)).toBe(false);
  });

  test("the panel asks for 10 fps and taking control sends bcontrol and no bresize", async () => {
    const sent: Record<string, unknown>[] = [];
    const sock = { readyState: 1, onopen: null as null | (() => void), onmessage: null as null | ((e: { data: unknown }) => void), onclose: null, send: (d: string) => void sent.push(JSON.parse(d)), close() {} };
    const feed = new BrowserFeed({ url: "ws://test/ws", createSocket: () => sock as never, getToken: async () => "tok" });
    await Promise.resolve();
    sock.onopen?.();
    sock.onmessage?.({ data: JSON.stringify({ type: "ready" }) });
    sent.length = 0;
    feed.subscribe("s1", "stage", PANEL_FPS);
    feed.subscribe("s1", "stage", PANEL_FPS);
    feed.control("s1", true);
    expect(sent).toEqual([{ type: "bsub", id: "s1", mode: "stage", maxFps: 10 }, { type: "bcontrol", id: "s1", take: true }]);
    feed.close();
  });
});

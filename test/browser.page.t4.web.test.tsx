import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserStage } from "../src/web/components/browser.stage.tsx";
import { BrowserTile, endLabel } from "../src/web/components/browser.tile.tsx";
import { showChip } from "../src/web/components/browser.canvas.tsx";
import { NEW_BROWSER_HINT } from "../src/web/components/browser.new.tsx";
import { ACTING_MS, activityStatus, lastStepText } from "../src/web/lib/browser.activity.ts";
import { defaultProfile, LAST_PROFILE_KEY, readLastProfile, readRecentUrls, RECENT_MAX, RECENT_URLS_KEY, recentForm, rememberStart, withRecent } from "../src/web/lib/browser.recent.ts";
import { statusOf } from "../src/web/lib/browser.view.ts";
import { emptySignals } from "../src/browser/browser.signals.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ownerSession, session } from "./web.browser.view.test.ts";

// test-only values
const NOW = 1_000_000;
const withStep = (ago: number) => ({ signals: { ...emptySignals(), steps: 1, lastStepAt: NOW - ago } });
const noop = () => {};

describe("one status for a session (B04)", () => {
  test("a recent step reads Working; a quiet agent reads Idle with how long; unknown activity says only Open, never Working; no clock keeps the control pill", () => {
    expect(statusOf(session(withStep(2_000)), NOW).label).toBe("Working");
    expect(statusOf(session(withStep(ACTING_MS + 1)), NOW).label).toBe("Idle 15s");
    expect(statusOf(session(withStep(130_000)), NOW)).toMatchObject({ key: "idle", label: "Idle 2m" });
    expect(statusOf(session(), NOW).label).toBe("Open");
    expect(activityStatus(session(), NOW)).toMatchObject({ label: "Open", tone: "neutral" });
    expect(statusOf(session()).label).toBe("Working");
  });

  test("before its first step the idle clock runs from when the session opened; waiting and paused beat activity", () => {
    expect(statusOf(session({ createdAt: NOW - 40_000, signals: emptySignals() }), NOW).label).toBe("Idle 40s");
    expect(statusOf(session({ ...withStep(1_000), attention: "captcha" }), NOW).label).toBe("Needs you");
    expect(statusOf(session({ ...withStep(1_000), control: "owner" }), NOW).label).toBe("Paused");
    expect(statusOf(ownerSession(), NOW).label).toBe("Yours");
  });

  test("the picture's chip only speaks for a problem with the picture, never Live or Idle", () => {
    expect(["live", "idle"].map((s) => showChip(s as never))).toEqual([false, false]);
    expect(["connecting", "reconnecting", "ended"].every((s) => showChip(s as never))).toBe(true);
  });

  test("Last: shows the action and how long ago", () => {
    expect(lastStepText({ lastAction: "snapshot", ...withStep(2_000) }, NOW)).toBe("Read the page · just now");
    expect(lastStepText({ lastAction: "snapshot", ...withStep(5 * 60_000) }, NOW)).toBe("Read the page · 5m ago");
    expect(lastStepText({ lastAction: "click" }, NOW)).toBe("Clicked");
    try {
      setCurrentLang("id");
      expect(lastStepText({ lastAction: "press", ...withStep(5 * 60_000) }, NOW)).toBe("Menekan tombol · 5 mnt lalu");
    } finally {
      setCurrentLang("en");
    }
  });
});

describe("End session (B01)", () => {
  test("a tile has an End session button for an agent's browser and Close browser for your own", () => {
    const agent = renderToStaticMarkup(<BrowserTile session={session()} feed={null} staged={false} onOpen={noop} onEnd={noop} />);
    expect(agent).toContain('aria-label="End session: Otto&#x27;s browser"');
    expect(renderToStaticMarkup(<BrowserTile session={ownerSession()} feed={null} staged={false} onOpen={noop} onEnd={noop} />)).toContain('aria-label="Close browser: Your browser"');
    expect(renderToStaticMarkup(<BrowserTile session={session()} feed={null} staged={false} onOpen={noop} />)).not.toContain("End session");
    expect(endLabel(session())).toBe("End session");
    expect(endLabel(ownerSession({ login: true }))).toBe("Close browser");
  });

  test("the stage of an agent's session has End session; yours has Close browser instead", () => {
    const stage = (s = session()) => renderToStaticMarkup(<BrowserStage session={s} feed={null} now={NOW} error={null} onClose={noop} onEnd={noop} />);
    expect(stage()).toContain('aria-label="End session"');
    expect(stage(ownerSession())).not.toContain('aria-label="End session"');
    expect(stage(ownerSession())).toContain("Close browser");
  });
});

describe("the stage follows the theme (B06)", () => {
  test("no fixed black or white: theme tokens, a compact header and 44 px buttons at 390", () => {
    const html = renderToStaticMarkup(<BrowserStage session={session()} feed={null} now={NOW} error={null} onClose={noop} />);
    expect(html).toContain("bg-background");
    expect(html).not.toContain("bg-black p-4");
    expect(html).not.toContain("text-white/");
    expect(html).toContain("max-sm:p-2");
    expect(html).toContain("max-sm:min-h-11");
    expect(html).toContain("max-sm:hidden"); // profile and started-by leave the first row
  });
});

describe("New browser memory (B15)", () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  beforeEach(() => {
    const store = new Map<string, string>();
    const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    Object.defineProperty(globalThis, "localStorage", { value: fake, configurable: true });
  });
  afterEach(() => {
    if (real) Object.defineProperty(globalThis, "localStorage", real);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  test("the profile defaults to the last used, else default, else the first, else a new one", () => {
    expect(defaultProfile(["admin", "default", "shop"], "shop")).toBe("shop");
    expect(defaultProfile(["admin", "default"], "gone")).toBe("default");
    expect(defaultProfile(["admin", "shop"], null)).toBe("admin");
    expect(defaultProfile([], "x")).toBe("");
  });

  test("recent pages: newest first, no repeats, five at most, and never a query or fragment", () => {
    expect(recentForm("https://shop.test/login?token=secret#x")).toBe("https://shop.test/login");
    expect(recentForm("https://shop.test/")).toBe("https://shop.test");
    expect(recentForm("javascript:alert(1)")).toBeNull();
    let list: string[] = [];
    for (let i = 0; i < 7; i++) list = withRecent(list, `https://s${i}.test/a`);
    expect(list).toHaveLength(RECENT_MAX);
    expect(list[0]).toBe("https://s6.test/a");
    expect(withRecent(list, "s4.test/a")[0]).toBe("https://s4.test/a"); // a bare host gets https://
    expect(withRecent(list, "s4.test/a").filter((u) => u === "https://s4.test/a")).toHaveLength(1);
    expect(withRecent(list, "ftp://x.test")).toEqual(list);
  });

  test("a start is remembered in the browser: the profile, and the page without its query", () => {
    rememberStart("shop", "https://shop.test/admin?session=abc");
    rememberStart("admin", "");
    expect(readLastProfile()).toBe("admin");
    expect(readRecentUrls()).toEqual(["https://shop.test/admin"]);
    expect(localStorage.getItem(LAST_PROFILE_KEY)).toBe("admin");
    expect(localStorage.getItem(RECENT_URLS_KEY)).not.toContain("abc");
    localStorage.setItem(RECENT_URLS_KEY, "{not json");
    expect(readRecentUrls()).toEqual([]);
  });

  test("the form says in one line what starting does", () => {
    expect(NEW_BROWSER_HINT).toContain("drive from this page");
    expect(NEW_BROWSER_HINT.split("\n")).toHaveLength(1);
  });
});

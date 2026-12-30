import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";
import { BUTTON_PX, RadialMenu, radialLayout, radialStep, StatusPill, TOUCH_BUTTON_PX } from "../src/web/components/companion.menu.tsx";
import { setOverrides } from "../src/web/lib/shortcuts.keys.ts";
import { SpeechBubble } from "../src/web/components/companion.subtitle.tsx";
import { COMPANION_KEY, COMPANION_MIGRATED_KEY, companionActions, companionMode, companionOn, setCompanionMinimized, setCompanionOn } from "../src/web/components/companion.layer.tsx";
import type { AppConversation } from "../src/web/lib/conversation.app.ts";
import { wordTimes } from "../src/web/lib/subtitle.timing.ts";

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, window: g.window };
let store = memory();
beforeEach(() => { store = memory(); g.localStorage = store; g.window = { dispatchEvent: () => true }; });
afterEach(() => { g.localStorage = saved.localStorage; g.window = saved.window; });

describe("radial layout", () => {
  const vw = 1440, vh = 900, size = 84;
  const dist = (p: { x: number; y: number }) => Math.hypot(p.x, p.y);

  test("buttons sit on one arc around the avatar, clear of it and of each other", () => {
    const at = radialLayout(5, { x: 720, y: 450 }, size, BUTTON_PX, vw, vh);
    expect(at).toHaveLength(5);
    const r = dist(at[0]!);
    for (const p of at) expect(Math.abs(dist(p) - r)).toBeLessThanOrEqual(1);
    expect(r).toBeGreaterThanOrEqual(size / 2 + BUTTON_PX / 2);
    for (let i = 1; i < at.length; i++) expect(Math.hypot(at[i]!.x - at[i - 1]!.x, at[i]!.y - at[i - 1]!.y)).toBeGreaterThanOrEqual(BUTTON_PX);
  });

  test("opens toward the page centre: up-left from the bottom right corner, down-right from the top left", () => {
    const br = radialLayout(4, { x: vw - 80, y: vh - 200 }, size, BUTTON_PX, vw, vh);
    const sum = (ps: { x: number; y: number }[]) => ps.reduce((s, p) => ({ x: s.x + p.x, y: s.y + p.y }), { x: 0, y: 0 });
    expect(sum(br).x).toBeLessThan(0);
    expect(sum(br).y).toBeLessThan(0);
    const tl = radialLayout(4, { x: 80, y: 120 }, size, BUTTON_PX, vw, vh);
    expect(sum(tl).x).toBeGreaterThan(0);
    expect(sum(tl).y).toBeGreaterThan(0);
  });

  test("every button stays on screen, even in a tight corner of a phone", () => {
    const pw = 360, ph = 640, c = { x: pw - 38, y: ph - 38 };
    for (const p of radialLayout(7, c, 60, TOUCH_BUTTON_PX, pw, ph)) {
      const x = c.x + p.x, y = c.y + p.y;
      expect(x - TOUCH_BUTTON_PX / 2).toBeGreaterThanOrEqual(0);
      expect(y - TOUCH_BUTTON_PX / 2).toBeGreaterThanOrEqual(0);
      expect(x + TOUCH_BUTTON_PX / 2).toBeLessThanOrEqual(pw);
      expect(y + TOUCH_BUTTON_PX / 2).toBeLessThanOrEqual(ph);
    }
  });

  test("many buttons push the arc out instead of wrapping round; none for no buttons", () => {
    const few = dist(radialLayout(3, { x: 720, y: 450 }, size, BUTTON_PX, vw, vh)[0]!);
    const many = dist(radialLayout(9, { x: 720, y: 450 }, size, BUTTON_PX, vw, vh)[0]!);
    expect(many).toBeGreaterThan(few);
    expect(radialLayout(0, { x: 0, y: 0 }, size, BUTTON_PX, vw, vh)).toEqual([]);
  });
});

describe("keyboard on the arc", () => {
  test("arrows move along it and wrap, Home and End jump to its ends, other keys do nothing", () => {
    expect(radialStep("ArrowRight", 0, 4)).toBe(1);
    expect(radialStep("ArrowDown", 3, 4)).toBe(0);
    expect(radialStep("ArrowLeft", 0, 4)).toBe(3);
    expect(radialStep("ArrowUp", 2, 4)).toBe(1);
    expect(radialStep("ArrowRight", -1, 4)).toBe(0); // nothing focused yet
    expect(radialStep("ArrowLeft", -1, 4)).toBe(3);
    expect(radialStep("Home", 2, 4)).toBe(0);
    expect(radialStep("End", 0, 4)).toBe(3);
    expect(radialStep("Enter", 0, 4)).toBeNull();
    expect(radialStep("Escape", 0, 4)).toBeNull(); // Esc is the companion root's: it closes and refocuses the avatar
    expect(radialStep("ArrowRight", 0, 0)).toBeNull();
  });
});

describe("menu actions", () => {
  const conv = (over: Partial<AppConversation> = {}): AppConversation =>
    ({ boundId: "m1", centralId: null, activeId: null, state: "off", hearing: false, live: "", note: null, pause: null, popOut: false, ...over });
  const opts = { micBusy: false, chatHref: "#/workspace?chat=m1", pip: { supported: true, open: false }, togglePip: () => {}, minimize: () => {} };

  test("each action has an icon and a label; Minimize, not Hide, comes last", () => {
    const a = companionActions(conv(), opts);
    expect(a.map((x) => x.id)).toEqual(["talk", "chat", "pip", "minimize"]);
    expect(a.map((x) => x.label)).toEqual(["Start conversation", "Open chat", "Pop out (stays on top)", "Minimize"]);
    for (const x of a) expect(typeof x.icon).toBe("object");
    expect(a.some((x) => /hide/i.test(x.label))).toBe(false);
  });

  test("while talking: End, Pause; paused: Resume; no chat yet: Start is disabled with the reason", () => {
    expect(companionActions(conv({ state: "listening", activeId: "m1" }), opts).slice(0, 2).map((x) => x.label)).toEqual(["End conversation", "Pause"]);
    expect(companionActions(conv({ state: "paused", activeId: "m1" }), opts).map((x) => x.id)).toContain("resume");
    const none = companionActions(conv({ boundId: null }), { ...opts, chatHref: null, pip: { supported: false, open: false } });
    expect(none[0]).toMatchObject({ disabled: true, title: expect.stringContaining("open a chat first") });
    expect(none.map((x) => x.id)).toEqual(["talk", "minimize"]);
  });

  describe("the hint names the key that works now", () => {
    const real = Object.getOwnPropertyDescriptor(navigator, "platform");
    beforeEach(() => Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" }));
    afterEach(() => {
      setOverrides([]);
      if (real) Object.defineProperty(navigator, "platform", real);
      else delete (navigator as { platform?: string }).platform;
    });
    const menu = (over: Partial<AppConversation> = {}, o: Partial<Parameters<typeof companionActions>[1]> = {}) =>
      <RadialMenu open actions={companionActions(conv(over), { ...opts, ...o })} anchor={{ current: null }} size={84} touch={false} vw={1440} vh={900} />;
    /** The opening tag of the button with this name. */
    const tag = (html: string, label: string) => html.match(/<button[^>]*>/g)?.find((b) => b.includes(`aria-label="${label}"`)) ?? "";
    const hint = (html: string, label: string, title: string, keys: string) => {
      expect(tag(html, label)).toContain(`title="${title}"`);
      expect(tag(html, label)).toContain(`aria-keyshortcuts="${keys}"`);
    };
    const pauseTip = "Pause: stop sending for now; nothing you say is sent until you resume";

    test("running: End and Pause; paused: Resume", () => {
      const running = renderToStaticMarkup(menu({ state: "listening", activeId: "m1" }));
      hint(running, "End conversation", "End conversation (⌥⇧E)", "Alt+Shift+E");
      hint(running, "Pause", `${pauseTip} (⌥⇧V)`, "Alt+Shift+V");
      hint(renderToStaticMarkup(menu({ state: "paused", activeId: "m1" })), "Resume listening", "Resume listening (⌥⇧V)", "Alt+Shift+V");
    });

    test("not running: Start, also when it is disabled for lack of a chat", () => {
      hint(renderToStaticMarkup(menu()), "Start conversation", "Start conversation (⌥⇧V)", "Alt+Shift+V");
      const none = renderToStaticMarkup(menu({ boundId: null }, { chatHref: null }));
      hint(none, "Start conversation", "Start conversation: open a chat first, the companion talks with its manager (⌥⇧V)", "Alt+Shift+V");
      expect(tag(none, "Start conversation")).toContain('disabled=""');
    });

    test("Send, chat, pop out, pop back and minimize have no key", () => {
      const out = renderToStaticMarkup(menu({ state: "listening", activeId: "m1", pause: 2 }));
      const back = renderToStaticMarkup(menu({}, { pip: { supported: true, open: true } }));
      for (const [html, label, title] of [[out, "Send now", "Send now"], [out, "Open chat", "Open chat"], [out, "Pop out (stays on top)", "Pop out (stays on top)"],
        [back, "Back into the page", "Back into the page"], [out, "Minimize", "Minimize into the header: Central&#x27;s row in the managers menu brings it back"]] as const) {
        expect(tag(html, label)).toContain(`title="${title}"`);
        expect(tag(html, label)).not.toContain("aria-keyshortcuts");
      }
    });

    test("a key the user changes shows without a reload; a key taken by another action leaves the hint bare", async () => {
      const restore = installTinyDom();
      const box = tinyBox(), root = createRoot(box);
      try {
        flushSync(() => root.render(menu({ state: "listening", activeId: "m1" })));
        expect(markupOf(box)).toContain('title="End conversation (⌥⇧E)"');
        flushSync(() => setOverrides(["endConversation=Alt+Shift+KeyX"]));
        expect(markupOf(box)).toContain('title="End conversation (⌥⇧X)"');
        expect(markupOf(box)).toContain('aria-keyshortcuts="Alt+Shift+X"');
        flushSync(() => setOverrides(["endConversation=Alt+Shift+KeyV"])); // conversation comes first and keeps it
        expect(markupOf(box)).toContain('title="End conversation"');
        expect(markupOf(box).match(/aria-keyshortcuts/g)).toHaveLength(1); // Pause's own
      } finally {
        flushSync(() => root.unmount());
        await Bun.sleep(20); // React's scheduler still reads window
        restore();
      }
    });
  });

  test("the status line is a small pill with its own dismiss", () => {
    const html = renderToStaticMarkup(<StatusPill note={{ text: "Conversation ended.", href: null }} />);
    expect(html).toContain('role="status"');
    expect(html).toContain("Conversation ended.");
    expect(html).toContain('aria-label="Dismiss"');
    expect(renderToStaticMarkup(<StatusPill note={null} />)).toBe("");
  });
});

describe("minimize", () => {
  test("minimize and restore; minimized still counts as on for the Settings switch", () => {
    setCompanionMinimized(false);
    expect(companionMode()).toBe("on");
    setCompanionMinimized(true);
    expect(companionMode()).toBe("min");
    expect(companionOn()).toBe(true);
    setCompanionMinimized(false);
    expect(companionMode()).toBe("on");
  });

  test("the Settings switch still turns it off for good", () => {
    setCompanionOn(false);
    expect(companionMode()).toBe("off");
    expect(store.m.get(COMPANION_MIGRATED_KEY)).toBe("1");
  });

  test("the old Hide flag (a stored off from before) reads as minimized, so the header brings it back", () => {
    store.m.set(COMPANION_KEY, "off");
    expect(companionMode()).toBe("min");
    setCompanionMinimized(false);
    expect(companionMode()).toBe("on");
  });

  test("blocked storage keeps the default", () => {
    expect(companionMode({ getItem: () => { throw new Error("denied"); } })).toBe("on");
  });
});

describe("bubble subtitles", () => {
  test("lights the word being spoken, as the Workspace's subtitle bar does", () => {
    const text = "Hello there dear owner";
    const line = { id: "c1", text, times: wordTimes(text, 4), clock: () => 2.2 };
    const html = renderToStaticMarkup(<SpeechBubble cur={line} live="" />);
    expect(html).toContain('aria-label="Companion speech"');
    expect(html.match(/data-lit="true"[^>]*>([^<]+)</)?.[1]).toBe("dear");
    expect(html).toContain("max-h-[2.8em]"); // two lines, the newest words kept in view
  });
});

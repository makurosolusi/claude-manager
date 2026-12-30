import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { COMPANION_KEY, COMPANION_MIGRATED_KEY, CompanionLayer, setCompanionMinimized, type CompanionMode } from "../src/web/components/companion.layer.tsx";
import { HeldRow } from "../src/web/components/held.row.tsx";
import { TOASTER_ID } from "../src/web/components/toaster.tsx";
import * as pips from "../src/web/lib/companion.pip.ts";
import * as app from "../src/web/lib/conversation.app.ts";
import { getHeld, HELD_LEFT_MS, HELD_MS, setHeld, setHeldClock } from "../src/web/lib/held.client.ts";
import { FULL_PICTURE_SELECTOR } from "../src/web/lib/layers.ts";
import * as managers from "../src/web/lib/managers.list.store.ts";

// T-2469: words that were heard and not sent always stand in exactly one place. The real companion layer is drawn here.

const WORDS = "besok saja";
const g = globalThis as unknown as Record<string, unknown>;
const PAGE = { innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
type Records = { target: { nodeName: string; open?: boolean } }[];

let now = 0;
let timers: { f: () => void; at: number }[] = [];
let sent: string[] = [];
let stage: { chat: boolean; keptHidden: boolean; picture: { width: number; height: number } | null };
let body: HTMLElement, toasts: HTMLElement, popped: HTMLElement, box: HTMLElement, root: Root;
let pip: Window | null;
let undo: (() => void)[] = [];
const watchers = new Set<(all: Records) => void>();

/** What a MutationObserver tells after the page changed. */
const changed = (all: Records = []) => [...watchers].forEach((f) => f(all));
const pass = (ms: number) => flushSync(() => {
  now += ms;
  for (const t of timers.filter((t) => t.at <= now)) { timers = timers.filter((x) => x !== t); t.f(); }
});
const hold = (text = WORDS) => flushSync(() => setHeld({ managerId: "m1", text, at: now, send: () => { sent.push(text); } }));
const draw = () => flushSync(() => root.render(<><CompanionLayer route={{ path: "/", params: new URLSearchParams() }} />{stage.chat && <HeldRow managerId="m1" />}</>));
const start = (mode: CompanionMode) => {
  localStorage.setItem(COMPANION_KEY, mode);
  localStorage.setItem(COMPANION_MIGRATED_KEY, "1");
  draw();
};
/** The places that show `text` now, each with its Send button. */
function places(text = WORDS): string[] {
  const all = { row: box, balloon: body, notice: toasts, popout: popped };
  return Object.entries(all).filter(([, el]) => {
    const html = markupOf(el), shown = html.includes(`>${text}<`) && !html.includes("inert");
    expect(html.match(/>Send</g)?.length ?? 0).toBe(html.includes(`>${text}<`) ? 1 : 0);
    return shown;
  }).map(([name]) => name);
}

beforeEach(() => {
  now = 0;
  timers = [];
  sent = [];
  pip = null;
  stage = { chat: false, keptHidden: false, picture: null };
  undo = [installTinyDom()];
  const swap = (on: Record<string, unknown>, next: Record<string, unknown>) => {
    const old = Object.keys(next).map((k) => [k, Object.getOwnPropertyDescriptor(on, k)] as const);
    Object.assign(on, next);
    undo.push(() => { for (const [k, d] of old) { if (d) Object.defineProperty(on, k, d); else delete on[k]; } });
  };
  body = tinyBox(); toasts = tinyBox(); popped = tinyBox(); box = tinyBox();
  const kept = new Map<string, string>();
  const heard = new Map<string, Set<(e: Event) => void>>();
  const picture = () => (stage.picture ? { getBoundingClientRect: () => stage.picture } : null);
  swap(g, { ...PAGE, localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }, MutationObserver: class {
    constructor(private f: (all: Records) => void) {}
    observe() { watchers.add(this.f); }
    disconnect() { watchers.delete(this.f); }
  } });
  swap(window as unknown as Record<string, unknown>, {
    addEventListener: (type: string, f: (e: Event) => void) => void heard.set(type, (heard.get(type) ?? new Set()).add(f)),
    removeEventListener: (type: string, f: (e: Event) => void) => void heard.get(type)?.delete(f),
    dispatchEvent: (e: Event) => { heard.get(e.type)?.forEach((f) => f(e)); return true; },
  });
  swap(document as unknown as Record<string, unknown>, {
    body, hidden: false, getElementById: (id: string) => (id === TOASTER_ID ? toasts : null),
    documentElement: { clientWidth: PAGE.innerWidth, clientHeight: PAGE.innerHeight },
    querySelector: (q: string) => (q === FULL_PICTURE_SELECTOR ? picture() : null),
    querySelectorAll: (q: string) => {
      if (q === FULL_PICTURE_SELECTOR) return [picture()].filter(Boolean);
      return q === "[data-held-row]" && markupOf(box).includes("data-held-row") ? [{ closest: () => (stage.keptHidden ? {} : null) }] : [];
    },
  });
  const conv: app.AppConversation = { boundId: "m1", centralId: null, activeId: "m1", state: "off", hearing: false, live: "", note: null, pause: null, popOut: false };
  const spies = [
    spyOn(app, "useAppConversation").mockImplementation(() => conv),
    spyOn(managers, "useManagerRows").mockImplementation(() => null),
    spyOn(pips, "useCompanionPip").mockImplementation(() => ({ win: pip, supported: true, open: async () => {}, close: () => {} })),
  ];
  undo.push(() => spies.forEach((s) => s.mockRestore()));
  setHeldClock({ now: () => now, set: (f, ms) => { const t = { f, at: now + ms }; timers.push(t); return t; }, clear: (t) => { timers = timers.filter((x) => x !== t); } });
  root = createRoot(box);
});
afterEach(async () => {
  flushSync(() => root.unmount());
  setHeld(null);
  setHeldClock();
  await Bun.sleep(20); // React's scheduler still reads window
  for (const f of undo.reverse()) f();
  watchers.clear();
});

describe("one place for the words", () => {
  test("companion on, no chat on screen: the balloon only", () => {
    start("on");
    hold();
    expect(places()).toEqual(["balloon"]);
  });

  test.each(["min", "off"] as const)("companion %s: a notice; Send sends once and it is gone", (mode) => {
    start(mode);
    hold();
    expect(places()).toEqual(["notice"]);
    expect(markupOf(toasts)).toContain(">Heard, not sent<");
    flushSync(() => press(toasts, "Send"));
    expect(sent).toEqual([WORDS]);
    expect(markupOf(toasts)).toBe("");
    expect(getHeld()).toBeNull();
  });

  test("companion minimized, the chat on screen: the row only", () => {
    stage.chat = true;
    start("min");
    hold();
    expect(places()).toEqual(["row"]);
  });

  test("the chat opened, hidden and shown again under the notice: one place, before anything else is drawn", () => {
    start("min");
    hold();
    stage.chat = true;
    draw();
    changed(); // not in flushSync: the notice must go by itself, at once
    expect(places()).toEqual(["row"]);
    stage.keptHidden = true;
    changed();
    expect(markupOf(toasts)).toContain(WORDS);
    stage.keptHidden = false;
    changed();
    expect(places()).toEqual(["row"]);
  });

  test("minimized while the balloon has the words, and brought back", () => {
    start("on");
    hold();
    flushSync(() => setCompanionMinimized(true));
    expect(places()).toEqual(["notice"]);
    flushSync(() => setCompanionMinimized(false));
    expect(places()).toEqual(["balloon"]);
  });

  test("popped out: that window only, with the words in place of what it says otherwise", () => {
    pip = { document: { body: popped } } as unknown as Window;
    start("on");
    expect(markupOf(popped)).toContain(">Companion<");
    hold();
    expect(places()).toEqual(["popout"]);
    expect(markupOf(popped)).toContain(">Heard, not sent<");
    expect(markupOf(popped)).not.toContain(">Companion<");
    flushSync(() => press(popped, "Send"));
    expect(sent).toEqual([WORDS]);
    expect(places()).toEqual([]);
  });

  test("popped out with the chat open: the row while its tab is seen, the window while the tab is hidden", () => {
    pip = { document: { body: popped } } as unknown as Window;
    stage.chat = true;
    start("on");
    hold();
    expect(places()).toEqual(["row"]);
    flushSync(() => setHeld(null));
    Object.assign(document, { hidden: true });
    hold();
    expect(markupOf(popped)).toContain(WORDS);
  });

  test("a full-screen picture: the notice; closed: the balloon", () => {
    start("on");
    hold();
    stage.picture = { width: PAGE.innerWidth, height: PAGE.innerHeight };
    flushSync(() => changed());
    expect(places()).toEqual(["notice"]);
    stage.picture = null;
    flushSync(() => changed());
    expect(places()).toEqual(["balloon"]);
  });

  test("a picture over the row's own chat: the notice while it covers the page, not for one in a small window", () => {
    stage.chat = true;
    start("on");
    hold();
    stage.picture = { width: 600, height: 400 };
    flushSync(() => changed());
    expect(places()).toEqual(["row"]);
    stage.picture = { width: PAGE.innerWidth, height: PAGE.innerHeight };
    flushSync(() => changed());
    expect(markupOf(toasts)).toContain(WORDS);
    stage.picture = null;
    flushSync(() => changed());
    expect(places()).toEqual(["row"]);
  });

  test.each(["on", "min", "off"] as const)("companion %s, nothing held: nothing is drawn, no live region has a word", (mode) => {
    start(mode);
    expect(places()).toEqual([]);
    expect(markupOf(toasts)).toBe("");
    expect(markupOf(box)).toBe("");
    expect(markupOf(body)).not.toContain("Heard");
  });
});

describe("the notice", () => {
  /** The `name` handler around the notice, through the props React keeps on its element. */
  const on = (name: string) => flushSync(() => {
    const el = box.childNodes[0]!;
    (Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))![1] as Record<string, () => void>)[name]!();
  });

  test.each(["on", "min", "off", "popped out"] as const)("companion %s: the time is over, the words are gone everywhere, nothing is sent", async (mode) => {
    if (mode === "popped out") pip = { document: { body: popped } } as unknown as Window;
    start(mode === "popped out" ? "on" : mode);
    hold();
    pass(HELD_MS - 1);
    expect(places()).toHaveLength(1);
    pass(1);
    expect(places()).toEqual([]);
    expect(markupOf(toasts)).toBe("");
    expect(sent).toEqual([]);
  });

  test("the pointer or the focus on it keeps the words", () => {
    start("min");
    hold();
    for (const [enter, leave] of [["onPointerEnter", "onPointerLeave"], ["onFocus", "onBlur"]] as const) {
      on(enter);
      pass(HELD_MS * 5);
      expect(places()).toEqual(["notice"]);
      on(leave);
      pass(HELD_LEFT_MS - 1);
      expect(places()).toEqual(["notice"]);
    }
    pass(1);
    expect(places()).toEqual([]);
  });

  test("its cross drops the words and sends nothing", () => {
    start("off");
    hold();
    flushSync(() => press(toasts, "Dismiss notice"));
    expect(getHeld()).toBeNull();
    expect(markupOf(toasts)).toBe("");
    expect(sent).toEqual([]);
  });

  test("60 words: all there, scrolling past four lines, the phone's button height, and no second cross", () => {
    const long = "kata ".repeat(60).trim();
    start("min");
    hold(long);
    const html = markupOf(toasts);
    expect(html).toContain(`>${long}<`);
    expect(html).not.toMatch(/line-clamp|truncate/);
    for (const name of ["max-h-[4.5lh]", "overflow-y-auto", "break-words", "font-semibold", "max-sm:h-11", "flex-none", "w-full"]) expect(html).toContain(name);
    expect(html).not.toContain('aria-label="Dismiss"');
  });

  test("popped out: a cross drops the words and sends nothing", () => {
    pip = { document: { body: popped } } as unknown as Window;
    start("on");
    hold();
    expect(markupOf(popped)).toContain("max-h-[4.5lh]");
    flushSync(() => press(popped, "Dismiss"));
    expect(getHeld()).toBeNull();
    expect(places()).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("a dialog that opens after it does not cover it", () => {
    let raised = 0;
    Object.assign(toasts, { matches: () => false, hidePopover() {}, showPopover: () => { raised++; } });
    start("min");
    hold();
    expect(raised).toBe(1);
    flushSync(() => changed([{ target: { nodeName: "DETAILS", open: true } }, { target: { nodeName: "DIALOG", open: false } }]));
    expect(raised).toBe(1);
    flushSync(() => changed([{ target: { nodeName: "DIALOG", open: true } }]));
    expect(raised).toBe(2);
  });
});

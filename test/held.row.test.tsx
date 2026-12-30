import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { HeldRow, HeldRowView } from "../src/web/components/held.row.tsx";
import { QuickRow } from "../src/web/components/quick.row.tsx";
import { getHeld, keepHeld, sendHeld, setHeld, setHeldClock } from "../src/web/lib/held.client.ts";
import { setQuickRow } from "../src/web/lib/quick.client.ts";

// T-2469: the line for words that were heard and not sent.

let now = 0;
let timers: { f: () => void; at: number }[] = [];
let sent: string[] = [];
const pass = (ms: number) => {
  now += ms;
  for (const t of timers.filter((t) => t.at <= now)) { timers = timers.filter((x) => x !== t); t.f(); }
};
const hold = (text: string, managerId = "m1") => setHeld({ managerId, text, at: now, send: () => { sent.push(text); } });

beforeEach(() => {
  now = 0;
  timers = [];
  sent = [];
  setHeldClock({ now: () => now, set: (f, ms) => { const t = { f, at: now + ms }; timers.push(t); return t; }, clear: (t) => { timers = timers.filter((x) => x !== t); } });
});
afterEach(() => {
  setHeld(null);
  setQuickRow(null);
  setHeldClock();
  setCurrentLang("en");
});

describe("the store", () => {
  test("Send twice sends once, and only for its own chat", () => {
    hold("halo");
    sendHeld("m2");
    expect(sent).toEqual([]);
    sendHeld("m1");
    sendHeld("m1");
    expect(sent).toEqual(["halo"]);
    expect(getHeld()).toBeNull();
    expect(timers).toEqual([]);
  });

  test("a newer row replaces the old one and has its own 12 s", () => {
    hold("lama");
    pass(8000);
    hold("baru");
    pass(8000);
    expect(getHeld()?.text).toBe("baru");
    sendHeld("m1");
    expect(sent).toEqual(["baru"]);
  });

  test("it goes by itself after 12 s", () => {
    hold("halo");
    pass(11_999);
    expect(getHeld()).not.toBeNull();
    pass(1);
    expect(getHeld()).toBeNull();
  });

  test.each(["pointer", "focus"] as const)("the %s on it keeps it; 4 s after it leaves it goes", (by) => {
    hold("halo");
    pass(11_000);
    keepHeld(by, true);
    pass(60_000);
    expect(getHeld()).not.toBeNull();
    keepHeld(by, false);
    pass(3999);
    expect(getHeld()).not.toBeNull();
    pass(1);
    expect(getHeld()).toBeNull();
  });

  test("an early leave does not shorten the 12 s, and both must leave", () => {
    hold("halo");
    keepHeld("pointer", true);
    keepHeld("pointer", false);
    pass(11_999);
    expect(getHeld()).not.toBeNull();
    keepHeld("pointer", true);
    keepHeld("focus", true);
    keepHeld("pointer", false);
    pass(60_000);
    expect(getHeld()).not.toBeNull();
  });
});

describe("the row", () => {
  const long = "kata ".repeat(120).trim();
  const view = () => renderToStaticMarkup(<HeldRowView row={{ managerId: "m1", text: long, at: 0, send() {} }} />);

  test("long words wrap whole, scroll past six lines, and Send and the cross keep their place", () => {
    const out = view();
    const [, classes] = new RegExp(`<p class="([^"]*)">${long}</p>`).exec(out)!;
    for (const name of ["max-h-[6.5lh]", "overflow-y-auto", "break-words", "whitespace-normal"]) expect(classes).toContain(name);
    expect(classes).not.toMatch(/truncate|line-clamp/);
    const button = /<button.*?<\/button>/.exec(out)![0];
    for (const name of ['data-variant="outline"', 'data-size="sm"', "max-sm:h-11", "flex-none", ">Send<"]) expect(button).toContain(name);
    expect(out).toMatch(/<button[^>]*aria-label="Dismiss"[^>]*max-sm:size-touch/);
    expect(out.match(/<button/g)).toHaveLength(2);
    expect(out).toContain("motion-reduce:transition-none");
  });

  test("only the muted line is announced, in both languages", () => {
    expect(view()).toMatch(/<p role="status" aria-live="polite"[^>]*>Heard, not sent\. Say “send it” to send\.<\/p>/);
    setCurrentLang("id");
    expect(view()).toContain("Terdengar, tidak dikirim. Ucapkan “kirim” untuk mengirim.");
    expect(view()).toContain(">Kirim</button>");
    expect(view()).toContain('aria-label="Buang"');
  });

  test("the cross drops the words, sends nothing and gives the focus to the message box; not on a touch screen", async () => {
    const restore = installTinyDom();
    const box = tinyBox(), root = createRoot(box);
    /** The cross's own handler, pressed inside a composer that holds the row and a message box. */
    const cross = (): ((e: object) => void) => {
      const find = (n: Node): ((e: object) => void) | null => {
        const p = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as Record<string, unknown> | undefined;
        if (p?.["aria-label"] === "Dismiss" && p.onClick) return p.onClick as (e: object) => void;
        for (const c of n.childNodes) { const hit = find(c); if (hit) return hit; }
        return null;
      };
      return find(box)!;
    };
    let focused = 0;
    const row = { closest: () => null, parentElement: { querySelector: (q: string) => (q === "textarea" ? { focus: () => { focused++; } } : null) } };
    try {
      for (const touch of [false, true]) {
        focused = 0;
        Object.assign(globalThis, { matchMedia: (q: string) => ({ matches: touch && q === "(pointer: coarse)", addEventListener() {}, removeEventListener() {} }) });
        flushSync(() => { hold("besok"); root.render(<HeldRow managerId="m1" />); });
        flushSync(() => cross()({ currentTarget: { closest: () => row } }));
        expect(focused).toBe(touch ? 0 : 1);
        expect(getHeld()).toBeNull();
        expect(sent).toEqual([]);
        await Bun.sleep(200);
        expect(markupOf(box)).toBe("");
      }
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(20);
      restore();
    }
  });

  test("is drawn for its chat only, above a running order's row, sends once and fades out", async () => {
    const restore = installTinyDom();
    const box = tinyBox();
    const root = createRoot(box);
    const draw = () => markupOf(box);
    const order = { managerId: "m1", turn: 1, page: "p1", heard: "buka", mac: "", step: null, did: [], unsure: [], stop() {} };
    try {
      flushSync(() => root.render(<><HeldRow managerId="m1" /><QuickRow managerId="m1" /></>));
      flushSync(() => { hold("untuk orang lain", "m2"); });
      expect(draw()).toBe("");
      flushSync(() => { hold("halo"); });
      expect(draw()).toContain("halo");
      flushSync(() => setQuickRow({ ...order, end: null }));
      expect(draw()).toMatch(/data-held-row[^]*halo[^]*>Send<[^]*buka/);
      expect(draw()).not.toContain("inert");
      flushSync(() => setQuickRow(null));
      expect(draw()).toContain("halo");
      flushSync(() => press(box, "Send"));
      expect(sent).toEqual(["halo"]);
      expect(draw()).toContain("opacity-0 ");
      await Bun.sleep(250);
      expect(draw()).not.toContain("halo");
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(20); // React's scheduler still reads window
      restore();
    }
  });
});

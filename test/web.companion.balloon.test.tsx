import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { AlertTriangle, AudioLines, Cpu, FileSearch, Mic, MicOff, PenLine, Power, Send, Users, Volume2 } from "lucide-react";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { BALLOON_CSS, BalloonView, CompanionBalloon, HeldBalloonView, pickPlace, slideOf } from "../src/web/components/companion.balloon.tsx";
import { HeldRow } from "../src/web/components/held.row.tsx";
import * as app from "../src/web/lib/conversation.app.ts";
import type { AppConversation } from "../src/web/lib/conversation.app.ts";
import { setHeld, setHeldClock } from "../src/web/lib/held.client.ts";
import * as managers from "../src/web/lib/managers.list.store.ts";
import { setQuickRow } from "../src/web/lib/quick.client.ts";
import { BALLOON, balloonOf, createHold, DONE_MS, ERROR_MS, SEARCH_TOOLS, wakingOf, type BalloonInput, type BalloonStatus } from "../src/web/lib/companion.status.ts";
import { CONV_SAY } from "../src/web/lib/conversation.vad.ts";

const base: BalloonInput = { state: "listening", pause: null, note: null, workers: 0 };
const of = (o: Partial<BalloonInput>) => balloonOf({ ...base, ...o });

describe("state to status", () => {
  test.each([
    [{ state: "listening" }, "listening", "👂", Mic, "Listening"],
    [{ state: "adding" }, "listening", "👂", Mic, "Listening"],
    [{ state: "hearing" }, "hearing", "🗣️", AudioLines, "Hearing you"],
    [{ state: "transcribing" }, "transcribing", "✍️", PenLine, "Writing down"],
    [{ state: "transcribing", waking: "Central" }, "transcribing", "✍️", PenLine, "Writing down"],
    [{ state: "sending" }, "sending", "📤", Send, "Sending"],
    [{ state: "sending", waking: "Central" }, "waking", "☕", Power, "Waking Central"],
    [{ state: "thinking", waking: "Otter" }, "waking", "☕", Power, "Waking Otter"],
    [{ state: "adding", waking: "Central" }, "waking", "☕", Power, "Waking Central"],
    [{ state: "hearing", waking: "Central" }, "hearing", "🗣️", AudioLines, "Hearing you"],
    [{ state: "listening", pause: 3 }, "sending", "📤", Send, "Sending"],
    [{ state: "thinking" }, "thinking", "🧠", Cpu, "Processing"],
    [{ state: "starting" }, "thinking", "🧠", Cpu, "Processing"],
    [{ state: "thinking", tool: "Grep" }, "searching", "🔍", FileSearch, "Searching data"],
    [{ state: "thinking", workers: 2 }, "team", "🤝", Users, "Team at work"],
    [{ state: "speaking" }, "speaking", "💬", Volume2, "Speaking"],
    [{ state: "paused" }, "paused", "⏸️", MicOff, "Paused"],
  ] as const)("%j", (o, kind, emoji, icon, label) => {
    const s = of(o as Partial<BalloonInput>)!;
    expect(s.kind).toBe(kind);
    expect(s.emoji).toContain(emoji);
    expect(s.icons).toContain(icon);
    expect(s.label).toBe(label);
  });

  test("every search tool reads as searching, others do not", () => {
    for (const t of ["Read", "Grep", "Glob", "WebSearch", "WebFetch"]) { expect(SEARCH_TOOLS.has(t)).toBe(true); expect(of({ state: "thinking", tool: t })?.kind).toBe("searching"); }
    expect(of({ state: "thinking", tool: "Edit" })?.kind).toBe("thinking");
  });

  test("a failure note while off is an error with its short words; idle and other notes show nothing", () => {
    const e = of({ state: "off", note: { text: CONV_SAY.notSent } })!;
    expect(e.kind).toBe("error");
    expect(e.label).toBe("Couldn't send");
    expect(e.emoji).toContain("⚠️");
    expect(e.icons).toContain(AlertTriangle);
    expect(of({ state: "off" })).toBeNull();
    expect(of({ state: "off", note: { text: CONV_SAY.stopped } })).toBeNull();
  });

  test("a manager row suspended or starting is being woken; one that runs or works is not (T-877)", () => {
    expect(wakingOf("suspended", "Central")).toBe("Central");
    expect(wakingOf("starting", "Otter")).toBe("Otter");
    for (const s of ["working", "waiting", "needs_you", "stuck", "exited", undefined]) expect(wakingOf(s, "Central")).toBeNull();
  });

  test("labels are two or three words", () => {
    for (const s of Object.values(BALLOON)) expect(s.label.split(" ").length).toBeLessThanOrEqual(3);
  });
});

describe("hold timing", () => {
  const fake = () => {
    let now = 0, id = 0;
    const timers = new Map<number, { at: number; f: () => void }>();
    return {
      clock: { set: (f: () => void, ms: number) => { timers.set(++id, { at: now + ms, f }); return id; }, clear: (t: unknown) => void timers.delete(t as number) },
      tick(ms: number) { now += ms; for (const [k, t] of [...timers]) if (t.at <= now) { timers.delete(k); t.f(); } },
    };
  };
  const seen = () => { const log: (string | null)[] = []; return { log, on: (s: BalloonStatus | null) => void log.push(s?.kind ?? null) }; };

  test("Done shows after a clean end and hides after DONE_MS", () => {
    const f = fake(), s = seen(), h = createHold(s.on, f.clock);
    h.feed(BALLOON.listening, false);
    h.feed(null, true);
    expect(s.log.at(-1)).toBe("done");
    f.tick(DONE_MS - 1);
    expect(s.log.at(-1)).toBe("done");
    f.tick(1);
    expect(s.log.at(-1)).toBeNull();
  });

  test("a new live status cancels the Done timer", () => {
    const f = fake(), s = seen(), h = createHold(s.on, f.clock);
    h.feed(null, true);
    h.feed(BALLOON.thinking, false);
    f.tick(DONE_MS * 2);
    expect(s.log.at(-1)).toBe("thinking");
  });

  test("an error stays ERROR_MS; idle with no end shows nothing", () => {
    const f = fake(), s = seen(), h = createHold(s.on, f.clock);
    h.feed(null, false);
    expect(s.log.at(-1)).toBeNull();
    h.feed(BALLOON.error, false);
    f.tick(ERROR_MS - 1);
    expect(s.log.at(-1)).toBe("error");
    f.tick(1);
    expect(s.log.at(-1)).toBeNull();
  });
});

describe("drawing", () => {
  const draw = (s: BalloonStatus, place: "side" | "above" | "below" = "side", toward: "left" | "right" = "left") => renderToStaticMarkup(<BalloonView status={s} place={place} toward={toward} />);

  test("each status renders its emoji, label and an svg icon, hidden from assistive tech", () => {
    for (const s of Object.values(BALLOON)) {
      const html = draw(s);
      expect(html).toContain(`data-balloon="${s.kind}"`);
      expect(html).toContain(s.label);
      for (const e of s.emoji) expect(html).toContain(e);
      expect(html).toContain("<svg");
      expect(html).toContain('aria-hidden="true"');
    }
  });

  test("animations: dots for listening, bars for speaking, none for paused", () => {
    expect(draw(BALLOON.listening)).toContain("cmb-dots");
    expect(draw(BALLOON.speaking)).toContain("cmb-bar");
    expect(draw(BALLOON.thinking)).toContain("cmb-ellipsis");
    expect(draw(BALLOON.paused)).not.toContain("cmb-dot");
  });

  test("leaving is marked; the tail follows the place", () => {
    expect(renderToStaticMarkup(<BalloonView status={BALLOON.done} place="above" toward="left" leaving />)).toContain("data-leaving");
    expect(draw(BALLOON.done, "above")).toContain("border-b-2");
    expect(draw(BALLOON.done, "side", "right")).toContain("border-l-2");
  });

  test("reduced motion stills every animation", () => {
    const m = BALLOON_CSS.slice(BALLOON_CSS.indexOf("@media (prefers-reduced-motion:reduce)"));
    for (const c of [".cmb,", ".cmb-dot", ".cmb-bar"]) expect(m).toContain(c);
    expect(m).toContain("animation:none!important");
  });
});

describe("placement", () => {
  const face = { x: 900, y: 500, w: 84, h: 84 }, ball = { w: 160, h: 36 };
  test("beside the avatar toward the page centre when clear", () => {
    expect(pickPlace(face, ball, "left", null, 1200, 800)).toBe("side");
  });
  test("above when the side would cover the composer stack", () => {
    expect(pickPlace(face, ball, "left", { x: 500, y: 480, w: 380, h: 200 }, 1200, 800)).toBe("above");
  });
  test("below when side and above are both covered or off screen", () => {
    expect(pickPlace({ x: 900, y: 10, w: 84, h: 84 }, ball, "left", { x: 500, y: 0, w: 300, h: 200 }, 1200, 800)).toBe("below");
  });
  test("the wide words balloon above a composer slides onto a phone's screen; at the right edge it needs no slide", () => {
    const wide = { w: 288, h: 110 }, stack = { x: 0, y: 700, w: 390, h: 144 }, left = { x: 8, y: 628, w: 60, h: 60 };
    expect(slideOf({ ...left, x: 322 }, wide.w)).toBe(0);
    const by = slideOf(left, wide.w);
    expect(left.x + left.w - wide.w + by).toBe(8);
    expect(pickPlace(left, wide, "right", stack, 390, 844, by)).toBe("above");
  });
});

describe("words that were heard and not sent (T-2469)", () => {
  const long = "kata ".repeat(60).trim();
  let sent: string[] = [];
  let box: HTMLElement, root: Root, restore: () => void, stage: { inChat: boolean; keptHidden: boolean }, changed: () => void;
  let conv: AppConversation;
  const spies: { mockRestore(): void }[] = [];
  const hold = (text: string) => flushSync(() => setHeld({ managerId: "m1", text, at: Date.now(), send: () => { sent.push(text); } }));
  const draw = (open = false) => flushSync(() => root.render(<><CompanionBalloon size={84} toward="left" open={open} />{stage.inChat && <HeldRow managerId="m1" />}</>));
  /** The balloon's own part of the page, and the chat's row. */
  const html = () => markupOf(box);
  const sends = () => html().match(/>Send</g)?.length ?? 0;
  const said = () => /data-balloon-say=""[^>]*>([^<]*)</.exec(html())![1];

  beforeEach(() => {
    sent = [];
    stage = { inChat: false, keptHidden: false };
    changed = () => {};
    conv = { boundId: "m1", centralId: null, activeId: "m1", state: "off", hearing: false, live: "", note: null, pause: null, popOut: false };
    restore = installTinyDom();
    spies.push(
      spyOn(app, "useAppConversation").mockImplementation(() => conv),
      spyOn(managers, "useManagerRows").mockImplementation(() => null),
      spyOn(document, "querySelectorAll").mockImplementation(((q: string) => {
        const row = q === "[data-held-row]" && html().includes("data-held-row");
        return row ? [{ closest: () => (stage.keptHidden ? {} : null) }] : [];
      }) as never),
    );
    (globalThis as Record<string, unknown>).MutationObserver = class { constructor(f: () => void) { changed = f; } observe() {} disconnect() { changed = () => {}; } };
    box = tinyBox();
    root = createRoot(box);
  });
  afterEach(async () => {
    flushSync(() => root.unmount());
    setHeld(null);
    setQuickRow(null);
    await Bun.sleep(20); // React's scheduler still reads window
    for (const s of spies.splice(0)) s.mockRestore();
    delete (globalThis as Record<string, unknown>).MutationObserver;
    restore();
  });

  test("another page open: the balloon has the words, the label and Send, and says the label once", () => {
    draw();
    hold("besok saja");
    expect(html()).toContain('data-balloon="held"');
    expect(html()).toContain("besok saja");
    expect(html()).toContain(">Heard, not sent<");
    expect(sends()).toBe(1);
    expect(said()).toBe("Heard, not sent");
    expect(html()).toContain("pointer-events-auto");
    expect(html()).not.toMatch(/<DIV[^>]*aria-hidden/); // only the cross's picture is
  });

  test("Send in the balloon sends once and the balloon goes away", async () => {
    draw();
    hold("besok saja");
    flushSync(() => press(box, "Send"));
    expect(sent).toEqual(["besok saja"]);
    expect(html()).toContain("inert");
    expect(html()).not.toContain("pointer-events-auto");
    await Bun.sleep(250);
    expect(html()).not.toContain("data-balloon=");
    expect(sent).toEqual(["besok saja"]);
  });

  test("the chat's row on screen: the balloon only says it listens; the page hidden or shown again moves the words", async () => {
    stage.inChat = true;
    conv = { ...conv, state: "listening" };
    draw();
    hold("besok saja");
    await Bun.sleep(20); // the status comes in an effect
    expect(html()).toContain('data-balloon="listening"');
    expect(html()).toContain(">Listening<");
    expect(html()).not.toContain(">Heard, not sent<");
    expect(said()).toBe("Listening");
    expect(html()).not.toContain('data-balloon="held"');
    expect(sends()).toBe(1);
    stage.keptHidden = true;
    flushSync(() => changed());
    expect(html()).toContain('data-balloon="held"');
    stage.keptHidden = false;
    flushSync(() => changed());
    expect(html()).not.toContain('data-balloon="held"');
    expect(sends()).toBe(1);
  });

  test.each(["off", "paused"] as const)("conversation %s: the words stay until their time is over", async (state) => {
    let end = () => {};
    setHeldClock({ now: () => Date.now(), set: (f) => { end = f; return 1; }, clear: () => { end = () => {}; } });
    try {
      conv = { ...conv, state: "listening" };
      draw();
      hold("besok saja");
      conv = { ...conv, state };
      draw();
      expect(html()).toContain('data-balloon="held"');
      expect(sends()).toBe(1);
      flushSync(() => end());
      await Bun.sleep(250);
      expect(html()).not.toContain("besok saja");
    } finally { setHeldClock(); }
  });

  test("over a running step; not while the menu is open", () => {
    conv = { ...conv, state: "thinking" };
    setQuickRow({ managerId: "m1", turn: 1, page: "p1", heard: "buka", mac: "", step: "Opening Notes", did: [], unsure: [], end: null, stop() {} });
    draw();
    expect(html()).toContain("Opening Notes");
    hold("besok saja");
    expect(html()).toContain('data-balloon="held"');
    expect(html()).not.toContain("Opening Notes");
    draw(true);
    expect(html()).not.toContain("data-balloon=");
    draw();
    expect(sends()).toBe(1);
  });

  test("300 characters can all be read, scrolling past four lines; Send and the cross keep their phone height", () => {
    const out = renderToStaticMarkup(<HeldBalloonView row={{ managerId: "m1", text: long, at: 0, send() {} }} place="above" toward="left" />);
    expect(long.length).toBeGreaterThanOrEqual(299);
    expect(out).toContain(`>${long}</p>`);
    expect(out).not.toContain("line-clamp");
    for (const name of ["max-h-[4.5lh]", "overflow-y-auto", "whitespace-normal", "max-w-[min(18rem,78vw)]", "max-sm:h-11", "max-sm:size-touch", "flex-none"]) expect(out).toContain(name);
  });

  test("its cross drops the words and sends nothing", async () => {
    draw();
    hold("besok saja");
    flushSync(() => press(box, "Dismiss"));
    expect(html()).toContain("inert");
    await Bun.sleep(250);
    expect(html()).not.toContain("data-balloon=");
    expect(sent).toEqual([]);
  });

  test("the pointer on it keeps the words; going away lets them go", () => {
    let armed = false;
    setHeldClock({ now: () => Date.now(), set: () => { armed = true; return 1; }, clear: () => { armed = false; } });
    try {
      draw();
      hold("besok saja");
      expect(armed).toBe(true);
      flushSync(() => handlerOf(box, "onPointerEnter")());
      expect(armed).toBe(false);
      draw(true);
      expect(armed).toBe(true);
    } finally { setHeldClock(); }
  });

  test("no held row: the status balloon takes no pointer and stays hidden from assistive tech", async () => {
    conv = { ...conv, state: "listening" };
    draw();
    await Bun.sleep(20); // the status comes in an effect
    expect(html()).toContain('data-balloon="listening"');
    expect(html()).toContain("pointer-events-none");
    expect(html()).toContain('aria-hidden="true"');
    expect(html()).not.toContain("pointer-events-auto");
    expect(sends()).toBe(0);
    expect(said()).toBe("Listening");
  });
});

/** The first `name` handler in the box, through the props React keeps on its element. */
function handlerOf(box: Node, name: string): () => void {
  const find = (n: Node): (() => void) | null => {
    const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as Record<string, () => void> | undefined;
    if (props?.[name]) return props[name];
    for (const c of n.childNodes) { const hit = find(c); if (hit) return hit; }
    return null;
  };
  const hit = find(box);
  if (!hit) throw new Error(`nothing has ${name}`);
  return hit;
}

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CompanionFace, moodOf, SpeechBubble } from "../src/web/components/companion.avatar.tsx";
import { bubbleLine, clampSpot, companionOn, CompanionSetting, DEFAULT_SPOT, dodgeComposer, readSpot, setCompanionOn, statusOf } from "../src/web/components/companion.layer.tsx";
import { MIC_FULL, MIC_GATE, micLevel, MOUTH_GATE, MOUTH_RANGE, mouthLevel, mouthOpen, mouthTap, resetMouth, ringOf, rms, smoothMouth } from "../src/web/lib/companion.mouth.ts";
import { levelOf } from "../src/web/lib/conversation.mic.ts";
import { copyStyles, pipSupported } from "../src/web/lib/companion.pip.ts";
import { ENTRIES } from "../src/web/lib/settings.registry.ts";
import type { SubtitleState } from "../src/web/lib/subtitle.store.ts";

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, window: g.window };
beforeEach(() => { g.localStorage = memory(); g.window = { dispatchEvent: () => true }; resetMouth(); });
afterEach(() => { g.localStorage = saved.localStorage; g.window = saved.window; resetMouth(); });

describe("mouth", () => {
  test("loudness to openness: shut under the gate, rising, wide open at the range, never past 1", () => {
    expect(mouthOpen(0)).toBe(0);
    expect(mouthOpen(MOUTH_GATE)).toBe(0);
    expect(mouthOpen(Number.NaN)).toBe(0);
    const quiet = mouthOpen(MOUTH_GATE + 0.02), loud = mouthOpen(MOUTH_GATE + 0.1);
    expect(quiet).toBeGreaterThan(0);
    expect(loud).toBeGreaterThan(quiet);
    expect(mouthOpen(MOUTH_GATE + MOUTH_RANGE)).toBe(1);
    expect(mouthOpen(5)).toBe(1);
  });

  test("opens at once, closes softly", () => {
    expect(smoothMouth(0.2, 0.9)).toBe(0.9);
    const closing = smoothMouth(1, 0);
    expect(closing).toBeGreaterThan(0);
    expect(closing).toBeLessThan(1);
  });

  test("rms of a frame", () => {
    expect(rms([])).toBe(0);
    expect(rms([0.5, -0.5, 0.5, -0.5])).toBeCloseTo(0.5);
  });

  test("the tap sits between the clip and the speakers, one per context, and its level drives the mouth", () => {
    let level = 0.3;
    const connected: unknown[] = [];
    const destination = {};
    let made = 0;
    const ctx = { destination, createAnalyser: () => { made++; return { fftSize: 0, connect: (n: unknown) => connected.push(n), getFloatTimeDomainData: (b: Float32Array) => b.fill(level) }; } } as unknown as AudioContext;
    expect(mouthLevel()).toBe(0); // nothing played yet
    const tap = mouthTap(ctx);
    expect(mouthTap(ctx)).toBe(tap);
    expect(made).toBe(1);
    expect(connected).toEqual([destination]);
    expect(mouthLevel()).toBe(mouthOpen(0.3));
    level = 0;
    expect(mouthLevel()).toBe(0);
  });

  test("the listening ring follows the conversation mic's level reader", () => {
    expect(micLevel()).toBe(0); // no mic open
    expect(ringOf(MIC_GATE)).toBe(0);
    expect(ringOf(MIC_FULL)).toBe(1);
    expect(ringOf(9)).toBe(1);
    let level = 0.05;
    const analyser = { fftSize: 1024, getFloatTimeDomainData: (b: Float32Array) => b.fill(level) } as unknown as AnalyserNode;
    const ctx = { createMediaStreamSource: () => ({ connect: () => undefined }), createAnalyser: () => analyser } as unknown as AudioContext;
    levelOf(ctx, {} as MediaStream); // the conversation mic opens
    expect(micLevel()).toBeCloseTo(ringOf(0.05));
    expect(micLevel()).toBeGreaterThan(0);
    level = 0;
    expect(micLevel()).toBe(0);
  });

  test("no analyser to be had: the clip goes straight to the speakers", () => {
    const destination = {};
    expect(mouthTap({ destination, createAnalyser: () => ({}) } as unknown as AudioContext)).toBe(destination as AudioNode);
  });
});

describe("states", () => {
  test("conversation states map to the face's moods", () => {
    expect(moodOf("off")).toBe("idle");
    expect(["listening", "adding", "hearing"].map((s) => moodOf(s as never))).toEqual(["listening", "listening", "listening"]);
    expect(["starting", "sending", "thinking"].map((s) => moodOf(s as never))).toEqual(["thinking", "thinking", "thinking"]);
    expect(moodOf("speaking")).toBe("speaking");
    expect(moodOf("paused")).toBe("paused");
  });

  test("the face carries its mood for the CSS, and still art under reduced motion", () => {
    const html = renderToStaticMarkup(<CompanionFace mood="listening" hearing size={112} />);
    expect(html).toContain('data-mood="listening"');
    expect(html).toContain('data-hearing="true"');
    expect(html).toContain('width="112"');
    expect(html).toContain("prefers-reduced-motion:reduce");
    expect(renderToStaticMarkup(<CompanionFace mood="idle" size={72} />)).not.toContain('data-hearing="true"');
  });

  test("the avatar's label says what the conversation does", () => {
    expect(statusOf({ state: "off", hearing: false, pause: null })).toBe("Companion");
    expect(statusOf({ state: "speaking", hearing: false, pause: null })).toBe("Companion, speaking");
    expect(statusOf({ state: "hearing", hearing: true, pause: 2 })).toBe("Companion, sending in 2");
  });
});

describe("speech bubble", () => {
  const line = { id: "c1", text: "Hello there owner", times: [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }], clock: null };
  const sub = (over: Partial<SubtitleState> = {}): SubtitleState => ({ cur: line as never, prev: null, hidden: false, ...over });

  test("shows the sentence off the chat page; the chat's subtitle bar has it on the chat page", () => {
    expect(bubbleLine(sub(), true, false)).toBe(line as never);
    expect(bubbleLine(sub(), true, true)).toBeNull();
    expect(bubbleLine(sub(), false, false)).toBeNull(); // Subtitles setting off
    expect(bubbleLine(sub({ hidden: true }), true, false)).toBeNull();
  });

  test("one span per word; the owner's live words when nothing is read; nothing at all otherwise", () => {
    const html = renderToStaticMarkup(<SpeechBubble cur={line as never} live="" />);
    expect(html).toContain('aria-label="Companion speech"');
    expect(html.match(/<span class="rounded-sm/g)?.length).toBe(3);
    expect(renderToStaticMarkup(<SpeechBubble cur={null} live="what I say" />)).toContain("what I say");
    expect(renderToStaticMarkup(<SpeechBubble cur={null} live="" />)).toBe("");
  });
});

describe("placement", () => {
  test("kept on screen", () => {
    expect(clampSpot({ right: -50, bottom: 5000 }, 112, 1000, 800)).toEqual({ right: 8, bottom: 800 - 112 - 8 });
  });

  test("never covers the composer: lifted above it when they overlap, untouched when clear", () => {
    const composer = { x: 300, y: 650, w: 700, h: 140 };
    const low = { right: 24, bottom: 40 };
    expect(dodgeComposer(low, 112, 1024, 800, composer)).toEqual({ right: 24, bottom: 800 - 650 + 12 });
    const clear = { right: 24, bottom: 300 };
    expect(dodgeComposer(clear, 112, 1024, 800, composer)).toBe(clear);
    expect(dodgeComposer(low, 112, 1024, 800, null)).toBe(low);
  });

  test("the remembered place, or the default", () => {
    const s = memory();
    expect(readSpot(s)).toEqual(DEFAULT_SPOT);
    s.setItem("cm-companion-pos", JSON.stringify({ right: 40, bottom: 200 }));
    expect(readSpot(s)).toEqual({ right: 40, bottom: 200 });
    s.setItem("cm-companion-pos", "nonsense");
    expect(readSpot(s)).toEqual(DEFAULT_SPOT);
  });
});

describe("setting", () => {
  test("on by default, off once turned off in this browser, and a blocked storage keeps the default", () => {
    expect(companionOn()).toBe(true);
    setCompanionOn(false);
    expect(companionOn()).toBe(false);
    setCompanionOn(true);
    expect(companionOn()).toBe(true);
    expect(companionOn({ getItem: () => { throw new Error("denied"); } })).toBe(true);
  });

  test("a browser-stored Voice setting with its row", () => {
    const e = ENTRIES.find((x) => x.id === "voice-companion")!;
    expect(e).toMatchObject({ section: "voice", store: "browser", scope: "browser", label: "Companion" });
    const html = renderToStaticMarkup(<CompanionSetting />);
    expect(html).toContain('id="setting-voice-companion"');
    expect(html).toContain('role="switch"');
    expect(html).toContain("checked");
  });
});

describe("pop-out", () => {
  test("offered only where Document Picture-in-Picture exists", () => {
    expect(pipSupported(undefined)).toBe(false);
    expect(pipSupported({})).toBe(false);
    expect(pipSupported({ documentPictureInPicture: { requestWindow: () => Promise.resolve({}) } })).toBe(true);
  });

  test("copies the page's styles and theme class into the pop-out", () => {
    const added: { tag: string; text?: string; href?: string }[] = [];
    const to = { head: { append: (el: { tag: string }) => added.push(el) }, documentElement: { className: "" }, createElement: (tag: string) => ({ tag }) };
    const from = { documentElement: { className: "dark" }, styleSheets: [
      { cssRules: [{ cssText: ".a{color:red}" }], href: null },
      { get cssRules(): never { throw new Error("cross-origin"); }, href: "https://cdn.example/x.css" },
    ] };
    copyStyles(from as unknown as Document, to as unknown as Document);
    expect(added).toEqual([{ tag: "style", textContent: ".a{color:red}" } as never, { tag: "link", rel: "stylesheet", href: "https://cdn.example/x.css" } as never]);
    expect(to.documentElement.className).toBe("dark");
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CompanionFace, moodOf, SpeechBubble } from "../src/web/components/companion.avatar.tsx";
import { GLOW, glowEye, nextBlinkMs, ROBOT_CSS } from "../src/web/components/companion.robot.tsx";
import { bubbleLine, clampSpot, columnRight, companionOn, CompanionSetting, DEFAULT_SPOT, defaultSpot, dodgeComposer, dodgeField, gutterSpot, readSpot, setCompanionOn, SIDE_PANEL_IDS, SIZE_PX, statusOf } from "../src/web/components/companion.layer.tsx";
import { TASKS_REGION_ID } from "../src/web/components/tasks.panel.tsx";
import { PANEL_ID } from "../src/web/components/workspace.panel.tsx";
import { DOCK_ID } from "../src/web/lib/workspace.layout.ts";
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

  test("the face is Central's robot: one glowing eye inside the status ring, static under reduced motion", () => {
    const html = renderToStaticMarkup(<CompanionFace mood="speaking" size={96} />);
    expect(html).toContain('data-companion="robot"');
    expect(html.match(/data-companion="eye"/g)?.length).toBe(1);
    expect(html).toContain('data-companion="eye-glow"');
    expect(html).toContain('class="cmp-ring"');
    expect(html).not.toContain("<image"); // vector only
    // Reduced motion stills the blink, breathing glow and scan; the speaking hook bails out before its frame loop.
    expect(ROBOT_CSS).toMatch(/prefers-reduced-motion:reduce\)\{\.cmr-lid,\.cmr-glow,\.cmr-scan\{animation:none!important/);
  });

  test("speaking: the eye's glow follows the reply's loudness, and blinks come every 2-4 s", () => {
    const attrs = new Map<string, string>();
    const el = { setAttribute: (k: string, v: string) => void attrs.set(k, v) };
    glowEye(el, 0);
    expect(Number(attrs.get("r"))).toBe(GLOW.r);
    expect(Number(attrs.get("opacity"))).toBeCloseTo(GLOW.opacity);
    glowEye(el, 0.5);
    const mid = Number(attrs.get("r"));
    expect(mid).toBeGreaterThan(GLOW.r);
    glowEye(el, 1);
    expect(Number(attrs.get("r"))).toBe(GLOW.r + GLOW.rGain);
    expect(Number(attrs.get("r"))).toBeGreaterThan(mid);
    expect(Number(attrs.get("opacity"))).toBeCloseTo(1);
    glowEye(el, 9);
    expect(Number(attrs.get("r"))).toBe(GLOW.r + GLOW.rGain); // clamped
    glowEye(el, Number.NaN);
    expect(Number(attrs.get("r"))).toBe(GLOW.r);
    expect(nextBlinkMs(0)).toBe(2000);
    expect(nextBlinkMs(0.999)).toBeLessThan(4000);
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

  test("a banner stacked above the composer is dodged too (the stack box, not only the composer)", () => {
    const stack = { x: 300, y: 560, w: 700, h: 230 }; // paused banner (y 560) + composer (y 650)
    const onBanner = { right: 24, bottom: 800 - 590 - 56 }; // sits over the banner's Resume button, clear of the composer
    expect(dodgeComposer(onBanner, 112, 1024, 800, { x: 300, y: 650, w: 700, h: 140 })).toBe(onBanner);
    expect(dodgeComposer(onBanner, 112, 1024, 800, stack)).toEqual({ right: 24, bottom: 800 - 560 + 12 });
  });

  test("first place: in the gutter beside the stack when it has room, above the stack when not", () => {
    const first = { right: 24, bottom: 168 };
    const stack = { x: 300, y: 560, w: 700, h: 230 };
    const roomy = gutterSpot(first, 112, 1440, 813, 1440, stack); // 440px gutter
    expect(roomy).toEqual({ right: 12, bottom: 813 - 790 + 12 });
    expect(dodgeComposer(roomy, 112, 1440, 813, stack)).toBe(roomy); // clear of the stack
    expect(gutterSpot(first, 112, 1440, 813, 1000 + 112 + 23, stack)).toBe(first); // one px short of size + 2 gaps
    expect(gutterSpot(first, 112, 1440, 813, 1000 + 112 + 24, stack)).not.toBe(first);
    expect(gutterSpot(first, 112, 1440, 813, null, stack)).toBe(first);
    expect(gutterSpot(first, 112, 1440, 813, 1440, null)).toBe(first);
    const narrow = dodgeComposer(first, 112, 1100, 813, { x: 300, y: 560, w: 700, h: 230 });
    expect(narrow.bottom).toBe(813 - 560 + 12); // no gutter: above the stack
  });

  test("the remembered place, or none (the first place follows the page)", () => {
    const s = memory();
    expect(readSpot(s)).toBeNull();
    s.setItem("cm-companion-pos", JSON.stringify({ right: 40, bottom: 200 }));
    expect(readSpot(s)).toEqual({ right: 40, bottom: 200 });
    s.setItem("cm-companion-pos", "nonsense");
    expect(readSpot(s)).toBeNull();
  });

  test("first place: bottom right of the main column, left of an open side panel (Overview at 1440x813)", () => {
    // Overview: #main is the centred 1280 px column; no side panel.
    const main = { x: 80, y: 56, w: 1280, h: 757 };
    expect(columnRight(main, [])).toBe(1360);
    expect(defaultSpot(1440, columnRight(main, []))).toEqual({ right: 1440 - 1360 + DEFAULT_SPOT.right, bottom: DEFAULT_SPOT.bottom });
    // Workspace: #main fills the window, the Files panel is open on the right: the avatar sits left of the panel.
    const full = { x: 0, y: 56, w: 1440, h: 757 };
    const panel = { x: 1000, y: 56, w: 440, h: 757 };
    const spot = defaultSpot(1440, columnRight(full, [panel]));
    expect(spot.right).toBe(440 + DEFAULT_SPOT.right);
    expect(1440 - spot.right).toBeLessThanOrEqual(panel.x); // its right edge stays left of the panel
    // A closed (zero-width) panel or one filling the column (full-page Tasks) does not count; no page measured: the old default.
    expect(columnRight(full, [{ ...panel, w: 0 }, { x: 10, y: 56, w: 1400, h: 757 }])).toBe(1440);
    expect(defaultSpot(1440, null)).toBe(DEFAULT_SPOT);
  });

  test("the side panel ids match the panels' own", () => {
    expect([...SIDE_PANEL_IDS]).toEqual([PANEL_ID, DOCK_ID, TASKS_REGION_ID]);
  });

  test("a focused field under the avatar: moved above it, else below, else to its left; untouched when clear", () => {
    const vw = 1440, vh = 813, size = SIZE_PX;
    const at = { right: 104, bottom: 168 }; // covers x 1224-1336, y 533-645
    const field = { x: 900, y: 560, w: 400, h: 36 };
    expect(dodgeField(at, size, vw, vh, field)).toEqual({ right: 104, bottom: vh - 560 + 12 });
    const top = { x: 900, y: 60, w: 400, h: 36 };
    const high = { right: 104, bottom: vh - 60 - 20 - size }; // avatar from y 20, over the top field
    expect(dodgeField(high, size, vw, vh, top)).toEqual({ right: 104, bottom: vh - 60 - 36 - 12 - size });
    const tall = { x: 900, y: 10, w: 400, h: 790 }; // no room above or below
    expect(dodgeField(at, size, vw, vh, tall)).toEqual({ right: vw - 900 + 12, bottom: 168 });
    const clear = { x: 100, y: 560, w: 300, h: 36 };
    expect(dodgeField(at, size, vw, vh, clear)).toBe(at);
    expect(dodgeField(at, size, vw, vh, null)).toBe(at);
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

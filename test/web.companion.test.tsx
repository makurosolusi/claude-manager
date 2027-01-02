import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CompanionFace, FACE_CSS, moodOf, NOD, nodHead } from "../src/web/components/companion.avatar.tsx";
import { SpeechBubble } from "../src/web/components/companion.subtitle.tsx";
import { checkSpot, type Seen, type Spot, clampSpot, clearArea,restSpot, nextSpot, dropSpot,staysClear, COMPANION_ROOT, companionHost, liveWords, columnRight, companionOn, DEFAULT_SPOT, defaultSpot, dodgeComposer, dodgeControls, dodgeField, gutterSpot, PHONE_SIZE_PX, pictureOpen, readSpot, setCompanionOn, SIDE_PANEL_IDS, SIZE_PX, statusOf } from "../src/web/components/companion.layer.tsx";
import { ActiveBody } from "../src/web/components/workspace.active.body.tsx";
import { emptyView, reduceView } from "../src/web/components/manager.session.model.tsx";
import { TidyScene } from "../src/web/components/tidy.scene.tsx";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";
import { ABOVE_BOX_SELECTOR,COMPOSER_STACK_SELECTOR, stackBox } from "../src/web/lib/composer.stack.ts";
import { radialLayout, TOUCH_BUTTON_PX } from "../src/web/components/companion.menu.tsx";
import { CompanionSetting }from "../src/web/components/companion.setting.tsx";
import { FULL_PICTURE, FULL_PICTURE_SELECTOR } from "../src/web/lib/layers.ts";
import { TASKS_REGION_ID } from "../src/web/components/tasks.panel.tsx";
import { PANEL_ID } from "../src/web/components/workspace.panel.tsx";
import { DOCK_ID } from "../src/web/lib/workspace.layout.ts";
import { MIC_FULL, MIC_GATE, micLevel, MOUTH_GATE, MOUTH_RANGE, mouthLevel, mouthOpen, mouthTap, resetMouth, ringOf, rms, smoothMouth } from "../src/web/lib/companion.mouth.ts";
import { levelOf } from "../src/web/lib/conversation.mic.ts";
import { copyStyles, pipSupported } from "../src/web/lib/companion.pip.ts";
import { ENTRIES } from "../src/web/lib/settings.registry.ts";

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
    const html = renderToStaticMarkup(<CompanionFace mood="listening" hearing size={SIZE_PX} />);
    expect(html).toContain('data-mood="listening"');
    expect(html).toContain('data-hearing="true"');
    expect(html).toContain('width="84"');
    expect(html).toContain("prefers-reduced-motion:reduce");
    expect(renderToStaticMarkup(<CompanionFace mood="idle" size={PHONE_SIZE_PX} />)).not.toContain('data-hearing="true"');
  });

  test("a little smaller than before: 84 px on desktop, 60 px on a phone", () => {
    expect(SIZE_PX).toBe(84);
    expect(PHONE_SIZE_PX).toBe(60);
  });

  test("the face is the manager's own person inside the status ring, no robot bust", () => {
    const html = renderToStaticMarkup(<CompanionFace mood="speaking" size={SIZE_PX} />);
    expect(html).toContain('data-avatar="manager"');
    expect(html).toContain('fill="#d5c9ee"'); // the house person's ground, as across the app
    expect(html).toContain('clip-path="url(#cmp-tile)"');
    expect(html).toContain('<svg aria-hidden="true" data-avatar="manager"'); // a bare svg: a span would not draw inside the ring's svg
    expect(html).toContain('class="cmp-ring"');
    expect(html).not.toContain('data-companion="robot"');
    expect(html).not.toContain("cmr-");
  });

  test("each mood has its motion: idle floats and breathes; listening leans; thinking tilts and spins faster; paused dims and stops", () => {
    expect(FACE_CSS).toContain(".cmp-bob{transform-origin:60px 96px;animation:cmp-bob");
    expect(FACE_CSS).toContain("[data-mood=idle] .cmp-aura{animation:cmp-breathe");
    expect(FACE_CSS).toMatch(/\[data-mood=listening\] \.cmp-head\{transform:[^}]*rotate\(-5deg\)/);
    expect(FACE_CSS).toContain("[data-mood=thinking] .cmp-head{animation:cmp-ponder");
    expect(FACE_CSS).toContain("[data-mood=thinking] .cmp-ring{animation-duration:1.6s}");
    expect(FACE_CSS).toContain("[data-mood=paused] .cmp-bob,[data-mood=paused] .cmp-ring{animation:none}");
    expect(FACE_CSS).toContain("[data-mood=paused] .cmp-face{opacity:.45");
    // Speaking's nod is set from script, so no CSS animation may fight it.
    expect(FACE_CSS).not.toContain("[data-mood=speaking]");
  });

  test("reduced motion: every animation and transition stops", () => {
    expect(FACE_CSS).toContain("@media (prefers-reduced-motion:reduce){.cmp-bob,.cmp-head,.cmp-aura,.cmp-ring{animation:none!important;transition:none!important}}");
  });

  test("speaking: the head nods and the glow pulses with the reply's loudness", () => {
    const head = { style: { transform: "", opacity: "" } }, aura = { style: { transform: "", opacity: "" } };
    nodHead(head, aura, 0);
    expect(head.style.transform).toBe("translateY(0.00px) rotate(0.00deg)");
    expect(Number(aura.style.opacity)).toBeCloseTo(NOD.glow);
    nodHead(head, aura, 0.5);
    expect(head.style.transform).toBe(`translateY(${(-NOD.lift / 2).toFixed(2)}px) rotate(${(NOD.tilt / 2).toFixed(2)}deg)`);
    const mid = Number(aura.style.opacity);
    expect(mid).toBeGreaterThan(NOD.glow);
    nodHead(head, aura, 1);
    expect(head.style.transform).toBe(`translateY(${(-NOD.lift).toFixed(2)}px) rotate(${NOD.tilt.toFixed(2)}deg)`);
    expect(Number(aura.style.opacity)).toBeCloseTo(1);
    nodHead(head, aura, 9);
    expect(head.style.transform).toBe(`translateY(${(-NOD.lift).toFixed(2)}px) rotate(${NOD.tilt.toFixed(2)}deg)`); // clamped
    nodHead(head, aura, Number.NaN);
    expect(head.style.transform).toBe("translateY(0.00px) rotate(0.00deg)");
    expect(NOD.lift).toBeLessThanOrEqual(4); // subtle, not cartoonish
  });

  test("the avatar's label says what the conversation does", () => {
    expect(statusOf({ state: "off", hearing: false, pause: null })).toBe("Companion");
    expect(statusOf({ state: "speaking", hearing: false, pause: null })).toBe("Companion, speaking");
    expect(statusOf({ state: "hearing", hearing: true, pause: 2 })).toBe("Companion, sending in 2");
  });
});

describe("speech bubble", () => {
  test("on a page other than /workspace: the owner's live words, the newest two lines; nothing without them", () => {
    const live = liveWords({ hearing: true, live: "buka halaman login" }, false);
    const html = renderToStaticMarkup(<SpeechBubble live={live} />);
    expect(html).toContain('aria-label="Companion speech"');
    expect(html).toContain("buka halaman login");
    expect(html).toContain("max-h-[2.8em]");
    expect(renderToStaticMarkup(<SpeechBubble live="" />)).toBe("");
  });

  test("none on the open chat (the composer shows them), or when he is not speaking", () => {
    expect(liveWords({ hearing: true, live: "hi" }, true)).toBe("");
    expect(liveWords({ hearing: false, live: "hi" }, false)).toBe("");
  });
});

describe("on top of every page (T-911)", () => {
  const el = (tagName: string) => ({ tagName }) as unknown as HTMLElement;
  const fakeDoc = (o: { full?: HTMLElement | null; modals?: HTMLElement[] }) => {
    const body = el("BODY");
    const doc = { fullscreenElement: o.full ?? null, body, querySelectorAll: (q: string) => (q === "dialog:modal" ? o.modals ?? [] : []) };
    return { doc: doc as unknown as Document, body };
  };

  test("a top-layer popover root with the toast z-index, clickable even under pointer-events-none", () => {
    expect(COMPANION_ROOT).toContain("z-(--z-toast)"); // above the browser's live view (Z.toast) where popovers are missing
    expect(COMPANION_ROOT).not.toContain("z-(--z-sticky)");
    expect(COMPANION_ROOT).toContain("pointer-events-auto");
    for (const reset of ["inset-auto", "m-0", "p-0", "border-0", "bg-transparent", "overflow-visible"]) expect(COMPANION_ROOT).toContain(reset);
  });

  test("mounts in the body with nothing over the page", () => {
    const { doc, body } = fakeDoc({});
    expect(companionHost(doc)).toBe(body);
  });

  test("a modal dialog is open: mounts inside the topmost one, so it is not inert", () => {
    const first = el("DIALOG"), top = el("DIALOG");
    expect(companionHost(fakeDoc({ modals: [first, top] }).doc)).toBe(top);
  });

  test("the browser's live view is full screen: mounts inside it, before any dialog; a bare canvas or video cannot hold it", () => {
    const stage = el("DIV");
    expect(companionHost(fakeDoc({ full: stage, modals: [el("DIALOG")] }).doc)).toBe(stage);
    const { doc, body } = fakeDoc({ full: el("CANVAS") });
    expect(companionHost(doc)).toBe(body);
  });

  test("F24: it stays away while a picture fills the screen: every viewer and the picture editor say so", async () => {
    const asked: string[] = [];
    const doc = (hit: unknown) => ({ querySelector: (q: string) => { asked.push(q); return hit; } }) as unknown as Document;
    expect([pictureOpen(doc({})), pictureOpen(doc(null)), asked[0]]).toEqual([true, false, FULL_PICTURE_SELECTOR]);
    expect(renderToStaticMarkup(<i {...FULL_PICTURE} />)).toContain("data-full-picture");
    for (const f of ["chat.lightbox.view", "browser.lightbox", "screenshot.editor", "update.dialog"]) expect([f, (await Bun.file(`${import.meta.dir}/../src/web/components/${f}.tsx`).text()).includes("{...FULL_PICTURE}")]).toEqual([f, true]);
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
    // A phone: low in the corner, above the footer line, so it is out of the text in the middle of the page.
    expect(defaultSpot(390, 390)).toEqual({ right: 8, bottom: 48 });
    expect(defaultSpot(390, null)).toEqual({ right: 8, bottom: 48 });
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

  test("on a page that asks for it, the avatar covers no control: the nearest free place, a full-width row only as the last resort", () => {
    const vw = 390, vh = 844, size = PHONE_SIZE_PX;
    const area = { x: 0, y: 48, w: vw, h: vh - 48 };
    const at = { right: 24, bottom: 168 }; // covers x 306-366, y 616-676
    const covers = (s: { right: number; bottom: number }, b: { x: number; y: number; w: number; h: number }) => {
      const x = vw - s.right - size, y = vh - s.bottom - size;
      return x < b.x + b.w && x + size > b.x && y < b.y + b.h && y + size > b.y;
    };
    const topic = { x: 296, y: 620, w: 86, h: 44 }; // "New topic"
    const moved = dodgeControls(at, size, vw, vh, area, [topic]);
    expect(covers(at, topic)).toBe(true);
    expect(covers(moved, topic)).toBe(false);
    expect(Math.abs(moved.bottom - at.bottom) + Math.abs(moved.right - at.right)).toBeLessThan(120); // it stays near
    const rows = Array.from({ length: 14 }, (_, i) => ({ x: 0, y: 48 + i * 57, w: vw, h: 57, row: true })); // no free place at all
    expect(dodgeControls(at, size, vw, vh, area, rows)).toBe(at);
    expect(covers(dodgeControls(at, size, vw, vh, area, [...rows, topic]), topic)).toBe(false);
    expect(dodgeControls(at, size, vw, vh, area, [{ x: 10, y: 100, w: 90, h: 44 }])).toBe(at);
    expect(dodgeControls(at, size, vw, vh, null, [topic])).toBe(at); // a page that does not ask
  });

  test("beside the chat whenever it is visible: a panel counts when 240 px of the column stay left of it", () => {
    const main = { x: 56, y: 56, w: 1384, h: 757 };
    const panel = (x: number, w = 1440 - x) => ({ x, y: 56, w, h: 757 });
    expect(columnRight(main, [panel(377)])).toBe(377); // a maximized panel
    expect(defaultSpot(1440, 377).right).toBe(1440 - 377 + 24);
    expect(columnRight({ ...main, x: 0, w: 1440 }, [panel(1000)])).toBe(1000);
    expect(columnRight({ ...main, x: 0, w: 1440 }, [panel(1000, 0), panel(10, 1400)])).toBe(1440);
    expect(columnRight(main, [panel(200)])).toBe(1440); // 144 px left
    expect(columnRight(main, [panel(296)])).toBe(296); // exactly 240
    expect(columnRight(main, [panel(1000), panel(700)])).toBe(700);
    expect(columnRight(null, [panel(700)])).toBeNull();
  });

  test("it stays where it is while that covers nothing and is on the part that is seen", () => {
    const vw = 390, vh = 844, size = PHONE_SIZE_PX, at = { right: 24, bottom: 168 }; // covers x 306-366, y 616-676
    const area = { x: 0, y: 0, w: vw, h: vh };
    expect(staysClear(at, size, vw, vh, area, [{ x: 10, y: 100, w: 90, h: 44 }])).toBe(true);
    expect(staysClear(at, size, vw, vh, area, [{ x: 296, y: 620, w: 86, h: 44 }])).toBe(false);
    expect(staysClear(at, size, vw, vh, { ...area, h: 600 }, [])).toBe(false);
    expect(staysClear(at, size, vw, vh, null, [])).toBe(false);
  });
});

/** An element as `clearArea` reads it: its box, the selectors it answers to and its children. */
interface Fake { tagName: string; is: string[];parent: Fake | null; all: () => Fake[]; getBoundingClientRect: () => object; getAttribute: (n: string) => string | null; matches: (sel: string) => boolean; closest: (sel: string) => Fake | null; querySelector: (sel: string) => Fake | null; querySelectorAll: (sel: string) => Fake[] }
function fake(is: string[], [x, y, w, h]: number[], children: Fake[] = []): Fake {
  const answers = (e: Fake, sel: string) => sel.split(", ").some((s) => e.is.includes(s));
  const el: Fake = {
    is, parent: null, tagName: is.includes("dialog") ? "DIALOG" : "DIV",
    all: () => children.flatMap((c) => [c, ...c.all()]),
    getBoundingClientRect: () => ({ left: x, top: y, width: w, height: h }),
    getAttribute: (n) => (n === "data-companion-row" && is.includes("[data-companion-row]") ? "" : null),
    matches: (sel) => answers(el, sel),
    closest: (sel) => (answers(el, sel) ? el : el.parent?.closest(sel) ?? null),
    querySelectorAll: (sel) => el.all().filter((e) => answers(e, sel)),
    querySelector: (sel) => el.querySelectorAll(sel)[0] ?? null,
  };
  for (const c of children) c.parent = el;
  return el;
}

describe("clear of the page", () => {
  const MARK = "[data-companion-clear]", BESIDE = "[data-companion-clear=beside]", PAGE = '[data-companion-clear=""]', ROW = "[data-companion-row]";
  const saved = { document: g.document, innerWidth: g.innerWidth, innerHeight: g.innerHeight };
  afterEach(() => Object.assign(g, saved));
  /** A window holding `body`, or the modal `dialog` in front of it. */
  const win = (vw: number, vh: number, body: Fake[], dialog?: Fake) => {
    const root = fake([], [0, 0, vw, vh], body);
    Object.assign(g, { innerWidth: vw, innerHeight: vh, document: { fullscreenElement: null, body: root, querySelectorAll: (sel: string) => (sel !== "dialog:modal" ? root.querySelectorAll(sel) : dialog ? [dialog] : []) } });
  };
  const overlaps = (s: { right: number; bottom: number }, size: number, b: Fake) => {
    const r = b.getBoundingClientRect() as { left: number; top: number; width: number; height: number };
    const x = innerWidth - s.right - size, y = innerHeight - s.bottom - size;
    return x < r.left + r.width && x + size > r.left && y < r.top + r.height && y + size > r.top;
  };
  const place = (s: { right: number; bottom: number }, size: number) => {
    const { area, controls } = clearArea(size);
    return dodgeControls(s, size, innerWidth, innerHeight, area, controls);
  };

  test("a page taller than the window: only the part on screen is searched, controls outside it do not count", () => {
    const below = fake(["button"], [0, 1200, 320, 40]), half = fake(["button"], [0, 780, 320, 40]);
    win(320, 800, [fake([PAGE], [0, -200, 320, 1500], [below, half, fake(["button"], [0, -100, 320, 40])])]);
    const { area, controls } = clearArea(60);
    expect(area).toEqual({ x: 0, y: 0, w: 320, h: 800 });
    expect(controls.map((c) => c.y)).toEqual([780]);
    for (const bottom of [0, 8, 400, 732]) {
      const s = place({ right: 8, bottom }, 60);
      expect(s.bottom).toBeGreaterThanOrEqual(0);
      expect(800 - s.bottom - 60).toBeGreaterThanOrEqual(0);
    }
    win(320, 800, [fake([PAGE], [0, 900, 320, 500])]); // wholly outside
    expect(clearArea(60).area).toBeNull();
  });

  test("a 320 px drawer: no menu, grip, go or close button is covered; a tile may be when nothing else is free", () => {
    const close = fake(["button"], [268, 8, 44, 44]);
    const small = [96, 196].flatMap((y) => [fake(["button"], [230, y, 44, 44]), fake(["button"], [274, y, 44, 44])]);
    const tiles = Array.from({ length: 8 }, (_, i) => fake(["summary", ROW], [16, 240 + i * 56, 288, 56]));
    const go = fake(["a"], [260, 700, 44, 44]);
    const body = fake([], [0, 64, 320, 900], [...small, ...tiles, go]);
    const dialog = fake(["dialog"], [0, 0, 320, 800], [close, body]);
    win(320, 800, [], dialog);
    for (const at of [{ right: 8, bottom: 48 }, { right: 8, bottom: 732 }, { right: 8, bottom: 600 }]) {
      const s = place(at, 60);
      for (const c of [close, go, ...small]) expect(overlaps(s, 60, c)).toBe(false);
    }
  });

  test("a drawer with room beside it: the avatar stands beside all of it", () => {
    const dialog = fake(["dialog"], [424, 0, 576, 700], [fake([], [424, 64, 576, 900])]);
    win(1000, 700, [], dialog);
    for (const bottom of [168, 580]) expect(overlaps(place({ right: 24, bottom }, SIZE_PX), SIZE_PX, dialog)).toBe(false);
  });

  const box = () => fake(["dialog"], [510, 350, 420, 200], [fake(["button"], [850, 500, 64, 36])]);
  const composer = () => fake([COMPOSER_STACK_SELECTOR], [300, 700, 800, 160]);

  test("a modal box that marks nothing: the avatar steps off it, stays when clear, and the message box behind does not count", () => {
    const dialog = box();
    win(1440, 900, [composer()], dialog);
    const on = { right: 1440 - 900 - SIZE_PX, bottom: 900 - 480 - SIZE_PX }; // over its button
    expect(overlaps(on, SIZE_PX, dialog)).toBe(true);
    const s = place(on, SIZE_PX);
    expect(overlaps(s, SIZE_PX, dialog)).toBe(false);
    expect(clampSpot(s, SIZE_PX, 1440, 900)).toEqual(s); // wholly in the window
    expect(clearArea(SIZE_PX).controls).toHaveLength(1); // the box alone
    const clear = { right: 24, bottom: 168 };
    expect(place(clear, SIZE_PX)).toBe(clear);
    win(1440, 900, [composer()]); // closed
    expect(place(on, SIZE_PX)).toBe(on);
  });

  test("a note over the message box counts as part of it: the avatar stands above the note, and back down once it is closed", () => {
    const stack = (notes: Fake[]) => fake([COMPOSER_STACK_SELECTOR], [300, 700, 800, 160], notes), note = fake([ABOVE_BOX_SELECTOR], [804, 600, 288, 92]);
    const at = { right: 1440 - 1000 - SIZE_PX, bottom: 900 - 690 }; // over the message box's right half, where the note opens
    win(1440, 900, [stack([note])]);
    expect(stackBox()).toEqual({ x: 300, y: 600, w: 800, h: 260 });
    const s = dodgeComposer(at, SIZE_PX, 1440, 900, stackBox());
    expect(overlaps(s, SIZE_PX, note)).toBe(false);
    expect(s.bottom).toBe(900 - 600 + 12);
    win(1440, 900, [stack([fake([ABOVE_BOX_SELECTOR], [0, 0, 0, 0])])]); // one that is not drawn
    expect(stackBox()).toEqual({ x: 300, y: 700, w: 800, h: 160 });
    expect(dodgeComposer(at, SIZE_PX, 1440, 900, stackBox())).toBe(at); // clear of the box alone: it stays
    win(1440, 900, []);
    expect(stackBox()).toBeNull();
  });

  test("a sheet over the whole phone: inside it, off its buttons and fields", () => {
    const controls = [fake(["button"], [326, 8, 44, 44]), fake(["textarea"], [16, 560, 358, 120]), fake(["button"], [250, 720, 124, 44])];
    win(390, 844, [], fake(["dialog"],[0, 0, 390, 844], controls));
    const s = place({ right: 24, bottom: 168 }, PHONE_SIZE_PX);
    for (const c of controls) expect(overlaps(s, PHONE_SIZE_PX, c)).toBe(false);
  });

  test("a mark inside the dialog wins; a full-screen view that is no dialog is as before", () => {
    const marked = fake(["dialog"], [0, 0, 1440, 900], [fake([MARK, PAGE], [500, 300, 400, 300])]);
    win(1440, 900, [], marked);
    expect(clearArea(SIZE_PX).area).toEqual({ x: 500, y: 300, w: 400, h: 300 });
    const view = fake([], [0, 0, 1440, 900], [fake(["button"], [1300, 700, 100, 40])]);
    win(1440, 900, []);
    Object.assign(g.document as object, { fullscreenElement: view });
    expect(clearArea(SIZE_PX)).toEqual({ area: null, controls: [] });
  });

  /** The Overview drawer filling a `vw` window: a 69 px head (title, close button) over content that scrolls. */
  const drawer = (vw: number, { title = 80, scrolled = 0, head = 69 } = {}) => {
    const close = fake(["button"], [vw - 52, 12, 44, 44]), words = fake(["h2"], [16, 20, title, 24]);
    const top = fake(["[data-companion-rest]"], [0, 0, vw, head], [words, close]);
    const content = fake(["button"], [vw - 60, 100 - scrolled, 44, 44]);
    const dialog = fake(["dialog"], [0, 0, vw, 800], [top, content]);
    win(vw, 800, [], dialog);
    return { close, words };
  };

  test("a sheet over the whole window: it rests in the head, clear of the title and the close button, however far it is scrolled", () => {
    for (const vw of [390, 320]) {
      const spots = [0, 40, 80, 400].map((scrolled) => {
        const { close, words } = drawer(vw, { scrolled });
        const s = restSpot(PHONE_SIZE_PX)!;
        expect(overlaps(s, PHONE_SIZE_PX, close)).toBe(false);
        expect(overlaps(s, PHONE_SIZE_PX, words)).toBe(false);
        return s;
      });
      expect(spots).toEqual(Array(4).fill({ right: 52 + 12, bottom: 800 - 64.5 }));
      // Its menu opens below and beside it, never past the top of the window.
      const c = { x: vw - spots[0]!.right - PHONE_SIZE_PX / 2, y: 800 - spots[0]!.bottom - PHONE_SIZE_PX / 2 };
      for (const p of radialLayout(5, c, PHONE_SIZE_PX, TOUCH_BUTTON_PX, vw, 800)) expect(c.y + p.y - TOUCH_BUTTON_PX / 2).toBeGreaterThanOrEqual(0);
    }
  });

  test("no rest without room in the head, beside a drawer, over a small box or once it is closed", () => {
    drawer(320, { title: 160 }); // 268 - 176 = 92 px: room
    expect(restSpot(PHONE_SIZE_PX)).not.toBeNull();
    drawer(320, { title: 180 }); // 72 px: less than 60 and two gaps
    expect(restSpot(PHONE_SIZE_PX)).toBeNull();
    drawer(320, { head: 44 }); // the people chat's sheet: a head lower than the avatar
    expect(restSpot(PHONE_SIZE_PX)).toBeNull();
    win(1000, 800, [], fake(["dialog"], [424, 0, 576, 800], [fake(["[data-companion-rest]"], [424, 0, 576, 69], [fake(["button"], [948, 12, 44, 44])])]));
    expect(restSpot(SIZE_PX)).toBeNull();
    win(1440, 900, [], box());
    expect(restSpot(SIZE_PX)).toBeNull();
    win(390, 800, []);
    expect(restSpot(PHONE_SIZE_PX)).toBeNull();
  });

  test("once the sheet is gone the head's place is not held: back to where it was", () => {
    const base = { right: 24, bottom: 168 }, head = { right: 64, bottom: 735 }, free = { right: 24, bottom: 300 };
    const stays = () => true;
    expect(nextSpot(head, base, base, true, stays)).toBeNull();
    expect(nextSpot(head, base, free, true, stays)).toBe(free);
    expect(nextSpot(head, base, free, false, stays)).toBe(head);
  });

  test("a drag out of a head is not remembered; anywhere else it is", () => {
    const store = memory();
    dropSpot({ right: 40, bottom: 200 }, true, store);
    expect(store.m.size).toBe(0);
    dropSpot({ right: 40, bottom: 200 }, false, store);
    expect(readSpot(store)).toEqual({ right: 40, bottom: 200 });
  });

  test("an unmarked page asks for nothing", () => {
    win(1440, 813, [fake(["button"], [1300, 600, 100, 40])]);
    expect(clearArea(SIZE_PX)).toEqual({ area: null, controls: [] });
    expect(place(DEFAULT_SPOT, SIZE_PX)).toBe(DEFAULT_SPOT);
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

/** The selectors the real markup gives the innermost marked element around `needle`, as a fake page is asked for them; none when nothing marks it. */
function marksOf(html: string, needle: string): string[] {
  const open: { tag: string; attrs: string }[] = [];
  const marks = (i: number): string[] => {
    const { tag, attrs } = open[i]!, is: string[] = [];
    if (tag === "a" || tag === "button" || tag === "summary") is.push(tag);
    if (attrs.includes('data-companion-row=""')) is.push("[data-companion-row]");
    if (attrs.includes('data-companion-clear=""')) is.push('[data-companion-clear=""]', "[data-companion-clear]");
    if (/class="[^"]*\btidy-card\b/.test(attrs)) is.push(".tidy-card");
    if (open[i - 1]?.attrs.includes('data-companion-text=""')) is.push("[data-companion-text] > *");
    return is;
  };
  for (const [part, end, tag, attrs] of html.matchAll(/<(\/?)([a-zA-Z0-9-]+)([^>]*)>|[^<]+/g)) {
    if (tag && end) open.splice(open.findLastIndex((e) => e.tag === tag));
    else if (tag && !/^(input|img|br|hr)$/.test(tag)) open.push({ tag, attrs: attrs! });
    if (tag ? part.includes(needle) : part === needle) { // a text exactly: a screen reader's heading repeats his words
      for (let i = open.length - 1; i >= 0; i--) if (marks(i).length) return marks(i);
      return [];
    }
  }
  throw new Error(`not drawn: ${needle}`);
}

describe("a manager chat", () => {
  const saved = { document: g.document, innerWidth: g.innerWidth, innerHeight: g.innerHeight };
  afterEach(() => Object.assign(g, saved));
  /** The real chat, drawn: an answer with its foot, then his message on its way. */
  const chatHtml = () => {
    let view = reduceView(emptyView(), { type: "user", uuid: "u1", text: "first ask" } as never);
    view = reduceView(view, { type: "message", msgId: "m1", text: "Long answer words.", toolUses: [] } as never);
    view = reduceView(view, { type: "user", uuid: "u2", text: "his own words" } as never);
    const noop = () => {};
    const data = {
      s: { view, approvals: [] }, act: { earlier: { items: [], before: null, loading: false, error: null }, actions: {} }, scroll: { ref: { current: null }, atBottom: true, jump: noop, follow: noop },
      out: { pending: [{ key: "p1", uuid: "q1", text: "waiting words", at: Date.now() }], retry: noop, dismiss: noop }, locator: {}, board: {}, paths: {}, standing: false, readOnly: false, deviceNames: {}, hidePaths: false, catching: {}, takeBack: noop,
    };
    const facts = { startup: null, empty: false, central: false, turnRuns: true, canSend: true, cards: { approvals: [], requests: [] }, crew: { speaker: CLAUDE_SPEAKER, model: "stand-in" } };
    return renderToStaticMarkup(<ActiveBody manager={{ id: "c1", transcriptPath: null, restarts: [] } as never} data={data as never} facts={facts as never} over={null} />);
  };
  const win = (vw: number, vh: number, body: Fake[]) => {
    const root = fake([], [0, 0, vw, vh], body);
    Object.assign(g, { innerWidth: vw, innerHeight: vh, document: { fullscreenElement: null, body: root, querySelectorAll: (sel: string) => (sel === "dialog:modal" ? [] : root.querySelectorAll(sel)) } });
  };
  const page = (html: string, box: number[], children: Fake[], more: string[] = []) => fake([...(html.includes('data-companion-clear=""') ? marksOf(html, "data-companion-clear") : []), ...more], box, children);
  const covers = (s: { right: number; bottom: number }, size: number, b: Fake) => {
    const r = b.getBoundingClientRect() as { left: number; top: number; width: number; height: number };
    const x = innerWidth - s.right - size, y = innerHeight - s.bottom - size;
    return x < r.left + r.width && x + size > r.left && y < r.top + r.height && y + size > r.top;
  };
  const place = (s: { right: number; bottom: number }, size: number) => {
    const { area, controls } = clearArea(size);
    return dodgeControls(s, size, innerWidth, innerHeight, area, controls);
  };
  /** Where the face's top left corner is at `x`, `y` of the window. */
  const at = (x: number, y: number, size = SIZE_PX) => ({ right: innerWidth - x - size, bottom: innerHeight - y - size });

  test("his bubble, its foot line and its buttons stay uncovered", () => {
    const html = chatHtml();
    const marked = (needle: string, box: number[]) => fake(marksOf(html, needle), box);
    const parts = [
      marked("Long answer words.", [380, 300, 545, 200]), marked("his own words", [700, 610, 360, 40]), marked("waiting words", [700, 654, 360, 40]),
      marked("Change", [900, 696, 60, 20]), marked("Take back", [970, 696, 90, 20]),
    ];
    win(1440, 900, [page(html, [364, 60, 712, 670], parts)]);
    const s = place(at(940, 600), SIZE_PX);
    for (const p of parts) expect(covers(s, SIZE_PX, p)).toBe(false);
  });

  test("under a long answer it stands in the free strip at the right, off the foot", () => {
    const html = chatHtml();
    const text = fake(marksOf(html, "Long answer words."), [380, 60, 545, 570]), foot = fake(marksOf(html, "stand-in"), [380, 640, 680, 32]);
    win(1440, 900, [page(html, [364, 60, 712, 670], [text, foot])]);
    const s = place(at(940, 600), SIZE_PX);
    expect(covers(s, SIZE_PX, text)).toBe(false);
    expect(covers(s, SIZE_PX, foot)).toBe(false);
  });

  test("a phone with no free place: text may be covered, a button or field never", () => {
    const html = chatHtml();
    const text = Array.from({ length: 10 }, (_, i) => fake(marksOf(html, "Long answer words."), [16, 56 + i * 65, 358, 65]));
    const press = [fake(["button"], [300, 600, 74, 44]), fake(["textarea"], [16, 60, 358, 80])];
    win(390, 844, [page(html, [0, 56, 390, 650], [...text, ...press])]);
    const s = place(at(300, 580, PHONE_SIZE_PX), PHONE_SIZE_PX);
    for (const p of press) expect(covers(s, PHONE_SIZE_PX, p)).toBe(false);
  });

  test("of two mounted chats the one on screen counts", () => {
    const html = chatHtml();
    const hidden = page(html, [364, 60, 712, 670], [fake(["button"], [380, 100, 60, 20])], ["[data-kept-hidden]"]);
    const button = fake(["button"], [970, 690, 90, 20]);
    win(1440, 900, [hidden, page(html, [364, 60, 712, 670], [button])]);
    expect(clearArea(SIZE_PX).controls.map((c) => c.x)).toEqual([970]);
    expect(covers(place(at(940, 600), SIZE_PX), SIZE_PX, button)).toBe(false);
  });

  test("a free place he dragged it to is kept exactly", () => {
    const html = chatHtml();
    win(1440, 900, [page(html, [364, 60, 712, 670], [fake(marksOf(html, "Long answer words."), [380, 60, 545, 300])])]);
    const mine = at(500, 500);
    expect(clearArea(SIZE_PX).area).not.toBeNull();
    expect(place(mine, SIZE_PX)).toBe(mine);
  });

  test("a list item scrolled out of sight is not looked into", () => {
    const html = chatHtml();
    const inside = fake(["button"], [380, 100, 60, 20]);
    let asked = 0;
    inside.getBoundingClientRect = () => { asked++; return { left: 380, top: -400, width: 60, height: 20 }; };
    win(1440, 900, [page(html, [364, 60, 712, 670], [fake(["li"], [364, -420, 712, 100], [inside])])]);
    expect(clearArea(SIZE_PX).controls).toEqual([]);
    expect(asked).toBe(0);
  });

  test("the tidying card may be covered only when nothing else is free", () => {
    const card = renderToStaticMarkup(<TidyScene at={null} line={<span />} />);
    win(1440, 900, [fake(['[data-companion-clear=""]'], [364, 60, 712, 670], [fake(marksOf(card, "tidy-card"), [500, 400, 416, 200])])]);
    expect(clearArea(SIZE_PX).controls).toEqual([{ x: 500, y: 400, w: 416, h: 200, row: true }]);
  });
});

describe("no hopping", () => {
  const saved = { document: g.document, innerWidth: g.innerWidth, innerHeight: g.innerHeight };
  afterEach(() => Object.assign(g, saved));
  const PAGE = '[data-companion-clear=""]', ROW = "[data-companion-row]";
  const size = SIZE_PX, vw = 1440, vh = 900;
  /** The face's top left corner at `x`, `y`. */
  const at = (x: number, y: number) => ({ right: vw - x - size, bottom: vh - y - size });
  const base = at(900, 500);
  /** A window with one marked page, which stays the same element while `show` changes what is on it. */
  const chat = () => {
    const page = fake([PAGE], [0, 0, vw, 800]);
    let now: Fake[] = [];
    page.all = () => now;
    const root = fake([], [0, 0, vw, vh], [page]);
    Object.assign(g, { innerWidth: vw, innerHeight: vh, document: { fullscreenElement: null, body: root, querySelectorAll: (sel: string) => (sel === "dialog:modal" ? [] : root.querySelectorAll(sel)) } });
    const show = (els: Fake[]) => { now = els; for (const e of els) e.parent = page; };
    let seen: Seen | null = null, spot: Spot | null = null;
    /** One check; where the face is after it. */
    const check = (els: Fake[]) => {
      show(els);
      const c = checkSpot(base, size, seen);
      seen = c.seen;
      spot = c.next(spot, false);
      return spot ?? base;
    };
    return { check };
  };
  /** A row under the face at its start, shifted by `dy`; all else free. */
  const under = (dy = 0) => fake([ROW], [880, 490 + dy, 150, 130]);
  /** `mark`ed boxes everywhere except a hole the face fits, its left top at `x`, `y`. */
  const hole = (x: number, y: number, mark = ROW) => {
    const w = size + 16;
    return [[0, 0, vw, y - 8], [0, y - 8 + w, vw, 900], [0, y - 8, x - 8, w], [x - 8 + w, y - 8, vw, w]].map((b) => fake([mark], b));
  };

  test("content moving under it does not move it; once still, it steps aside once", () => {
    const c = chat();
    expect(c.check([])).toBe(base);
    for (let i = 1; i <= 5; i++) expect(c.check([under(i * 3)])).toBe(base);
    const moved = c.check([under(15)]);
    expect(moved).not.toBe(base);
    expect(Math.hypot(moved.right - base.right, moved.bottom - base.bottom)).toBeLessThanOrEqual(240);
    expect(c.check([under(15)])).toBe(moved);
  });

  test("a growing row counts as moving", () => {
    const c = chat();
    c.check([]);
    expect(c.check([fake([ROW], [880, 490, 150, 130])])).toBe(base);
    expect(c.check([fake([ROW], [880, 490, 150, 160])])).toBe(base);
  });

  test("only rows under it and the free place far off: it stays at the start", () => {
    const c = chat();
    expect(c.check(hole(512, 512))).toBe(base); // 388 px away, on the search's 24 px grid
  });

  test("a link under it goes to the free place however far", () => {
    const c = chat();
    expect(c.check(hole(512, 512, "a"))).toEqual(at(512, 512));
  });

  test("a composer growing under it lifts it at once, also while content moves", () => {
    const c = chat();
    const composer = fake([COMPOSER_STACK_SELECTOR], [300, 560, 900, 300]);
    c.check([]);
    const root = (g.document as { body: Fake }).body, own = root.querySelectorAll;
    root.querySelectorAll = (sel) => (sel === COMPOSER_STACK_SELECTOR ? [composer] : own(sel));
    expect(c.check([under(3)]).bottom).toBe(vh - 560 + 12);
  });

  test("the start free again while content moves: it returns only once content is still", () => {
    const c = chat();
    const aside = c.check([under()]); // the first check after the chat opens decides at once
    expect(aside).not.toBe(base);
    expect(c.check([fake([ROW], [100, 100, 100, 40])])).toBe(aside);
    expect(c.check([fake([ROW], [100, 100, 100, 40])])).toBe(base);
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

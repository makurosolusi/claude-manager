import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ChipBody, SpeechChip } from "../src/web/components/speech.chip.tsx";
import { SpeechLine } from "../src/web/components/speech.controls.tsx";
import { VoiceControls } from "../src/web/components/voice.button.tsx";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { getSpeech, addSpeechPlayer, pauseSpeech, resetSpeechStop, resumeSpeech, setSpeechEars, speechChanged, stopAllSpeech } from "../src/web/lib/voice.stop.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// Where the speaking controls stand (T-2815): in one message box, else in the status bar or a row of their own; nothing floats.

const g = globalThis as unknown as Record<string, unknown>;
let on = false, held = false, speaker = "m1";
let restoreDom = () => {};
let proto: Record<string, unknown>;
const roots: Root[] = [];
/** Boxes that have no size (hidden), or stand under something that is inert. */
const hidden = new Set<unknown>(), inert = new Set<unknown>();
let looks: (() => void)[] = [];
const saved = ["IntersectionObserver", "MutationObserver", "getComputedStyle", "innerWidth", "innerHeight"].map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);

class Watcher {
  constructor(private look: () => void) {}
  observe(): void { looks.push(this.look); }
  disconnect(): void { looks = looks.filter((f) => f !== this.look); }
}

beforeEach(() => {
  restoreDom = installTinyDom();
  Object.assign(g, { IntersectionObserver: Watcher, MutationObserver: Watcher, getComputedStyle: () => ({ overflowY: "visible" }), innerWidth: 1200, innerHeight: 800 });
  proto = Object.getPrototypeOf(tinyBox()) as Record<string, unknown>;
  const { getBoundingClientRect, closest } = proto;
  proto.realRect = getBoundingClientRect;
  proto.realClosest = closest;
  proto.getBoundingClientRect = function (this: unknown) {
    const size = hidden.has(this) ? 0 : 32;
    return { top: 0, left: 0, right: size, bottom: size, width: size, height: size };
  };
  proto.closest = function (this: unknown) { return inert.has(this) ? this : null; };
  resetSpeechStop();
  on = held = false;
  speaker = "m1";
  addSpeechPlayer({ active: () => on, stop: () => { const was = on; on = held = false; return was; }, pause: () => { held = true; }, resume: () => { held = false; }, paused: () => held, who: () => speaker });
});

afterEach(async () => {
  flushSync(() => roots.splice(0).forEach((r) => r.unmount()));
  resetSpeechStop();
  setCurrentLang("en");
  closeManagersSocket();
  await Bun.sleep(5); // React finishes its work while the page is still there
  hidden.clear();
  inert.clear();
  looks = [];
  proto.getBoundingClientRect = proto.realRect;
  proto.closest = proto.realClosest;
  delete proto.realRect;
  delete proto.realClosest;
  for (const [k, d] of saved) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
  restoreDom();
});

const speak = () => { on = true; flushSync(() => speechChanged()); };
const draw = (node: React.ReactNode) => {
  const box = tinyBox(), root = createRoot(box);
  roots.push(root);
  flushSync(() => root.render(node));
  return { box, root };
};
/** A message box: `box` is the element that holds the chip, the one that is seen or not. */
const messageBox = (managerId: string) => draw(createElement(SpeechChip, { managerId }));
type Node = { nodeType: number; nodeValue: string | null; childNodes: ArrayLike<Node>; getAttribute?: (k: string) => string | null };
const labels = (n: Node): string[] => [...(n.getAttribute?.("aria-label") ? [n.getAttribute("aria-label")!] : []), ...Array.from(n.childNodes).flatMap(labels)];
const said = (box: HTMLElement) => labels(box as unknown as Node);
const textOf = (box: HTMLElement) => box.textContent ?? "";
const has = (box: HTMLElement) => said(box).includes("Stop");
const lookAgain = () => flushSync(() => [...looks].forEach((f) => f()));
/** The press on Stop, which acts before the click does. */
function pressStop(box: HTMLElement): void {
  const find = (n: Node): ((e: object) => void) | null => {
    const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { onPointerDown?: (e: object) => void } | undefined;
    if (props?.onPointerDown && n.getAttribute?.("aria-label") === "Stop") return props.onPointerDown;
    for (const c of Array.from(n.childNodes)) { const hit = find(c); if (hit) return hit; }
    return null;
  };
  const go = find(box as unknown as Node);
  if (!go) throw new Error("no Stop to press");
  flushSync(() => go({ button: 0 }));
}

describe("the chip in the message box", () => {
  const body = () => renderToStaticMarkup(<ChipBody speech={getSpeech()} name="Kucing" onShow={() => undefined} />);

  test("bars and the name that show what is read, Pause and Stop; no Turn voice off; the name is drawn at every width", () => {
    speak();
    const html = body();
    expect(html).toContain('aria-label="Kucing is speaking. Show what is read"');
    expect(html).toContain('aria-label="Pause"');
    expect(html).toContain('aria-label="Stop"');
    expect(html).not.toContain("Turn voice off");
    expect(html).toContain('<span class="max-w-28 truncate">Kucing</span>');
    expect(html).not.toContain("box:hidden");
    expect(html).toStartWith('<div role="group" aria-label="Voice" class="flex h-8'); // in the row's flow
    expect(/^<div[^>]*(fixed|absolute|popover)/.test(html)).toBe(false);
  });

  test("paused: still grey bars, the name with a mark that is never cut, and Go on", () => {
    speak();
    pauseSpeech();
    const html = body();
    expect(html).toContain('aria-label="Kucing is paused. Show what is read"');
    expect(html).toContain('data-still="true"');
    expect(html).toContain('aria-label="Go on"');
    expect(html).toContain('<span class="max-w-28 truncate">Kucing</span><span class="flex-none">· paused</span>');
    expect(html).not.toContain("box:hidden");
    setCurrentLang("id");
    expect(body()).toContain(">· dijeda</span>");
  });

  test("in Indonesian", () => {
    setCurrentLang("id");
    speak();
    expect(body()).toContain('aria-label="Kucing sedang berbicara. Tampilkan yang dibacakan"');
  });

  test("another computer reads: its name on the chip, and Pause, Go on and Stop act on it", () => {
    const did: string[] = [];
    resetSpeechStop(async () => void did.push("stop"));
    const ears = (state: "speaking" | "paused", name = "air-malik") => setSpeechEars({ state, name, managerId: "m1" }, (what) => (did.push(what), true));
    ears("speaking");
    expect(body()).toContain('aria-label="Kucing is speaking on air-malik. Show what is read"');
    expect(body()).toContain('<span class="max-w-28 truncate text-muted-foreground">on air-malik</span>');
    pauseSpeech();
    ears("paused");
    expect(body()).toContain('aria-label="Go on"');
    resumeSpeech();
    ears("speaking");
    setCurrentLang("id");
    expect(body()).toContain('aria-label="Kucing sedang berbicara di air-malik. Tampilkan yang dibacakan"');
    stopAllSpeech();
    expect(did).toEqual(["pause", "go", "stop"]);
    setSpeechEars(null);
    expect(getSpeech()).toEqual({ state: "idle" });
  });

  test("this page's own voice goes before another computer's", () => {
    setSpeechEars({ state: "speaking", name: "air-malik", managerId: "m2" });
    speak();
    expect(getSpeech()).toEqual({ state: "speaking", managerId: "m1" });
    on = false;
    speechChanged();
    expect(getSpeech()).toEqual({ state: "speaking", managerId: "m2", at: "air-malik" });
  });

  test("nothing speaks: nothing in the box; Stop takes it away at once", () => {
    const { box } = messageBox("m1");
    expect(has(box)).toBe(false);
    speak();
    expect(has(box)).toBe(true);
    pressStop(box);
    expect([has(box), getSpeech().state]).toEqual([false, "idle"]);
  });

  test("it is the first thing in the row of voice buttons, left of the mic", () => {
    const noop = () => {};
    const { box } = draw(createElement(VoiceControls, {
      talk: { mic: { state: "idle", elapsed: 0, message: null, code: null, toggle: noop, discard: noop, dismiss: noop }, noting: false, talking: false },
      conv: { state: "off", hearing: false, pause: null, resumable: false, sendNow: noop, resume: noop, start: noop, stop: noop },
      replies: { view: null, turnOn: noop, turnOff: noop }, managed: true, managerId: "m1", canConverse: false, micBusy: false, onMenu: noop, note: null,
    }));
    speak();
    const names = said(box).filter((l) => l !== "Voice");
    expect(names.slice(0, 3)).toEqual(["Your manager is speaking. Show what is read", "Pause", "Stop"]);
    expect(names.length).toBeGreaterThan(3); // the mic comes after
  });
});

describe("which box has it", () => {
  test("the speaker's box alone, wherever it stands", () => {
    const other = messageBox("m2"), own = messageBox("m1");
    speak();
    expect([has(other.box), has(own.box)]).toEqual([false, true]);
  });

  test("none of the boxes is the speaker's: the first one that can be seen", () => {
    speaker = "m9";
    const a = draw(createElement(SpeechChip, { managerId: "m1" })), b = messageBox("m2");
    speak();
    expect([has(a.box), has(b.box)]).toEqual([true, false]);
    hidden.add(a.box);
    lookAgain();
    expect([has(a.box), has(b.box)]).toEqual([false, true]);
  });

  test("the speaker's box is covered: the other one takes it; seen again, it goes back", () => {
    const own = messageBox("m1"), other = messageBox("m2");
    speak();
    inert.add(own.box);
    lookAgain();
    expect([has(own.box), has(other.box)]).toEqual([false, true]);
    inert.clear();
    lookAgain();
    expect([has(own.box), has(other.box)]).toEqual([true, false]);
  });
});

describe("the line where no box can be seen", () => {
  test("stays away while a box has the chip, and comes when the box goes", () => {
    const line = draw(createElement(SpeechLine));
    const chat = messageBox("m1");
    speak();
    expect([has(chat.box), textOf(line.box)]).toEqual([true, ""]);
    flushSync(() => chat.root.unmount());
    roots.splice(roots.indexOf(chat.root), 1);
    expect(textOf(line.box)).toContain("Your manager is speaking");
    expect(textOf(line.box)).toContain("Stop");
  });

  test("the narrow row takes room in the page: 44px, not fixed, no Turn voice off", () => {
    speak();
    const row = draw(createElement(SpeechLine, { narrow: true }));
    const section = (row.box as unknown as { childNodes: { getAttribute(k: string): string }[] }).childNodes[0]!;
    expect(section.getAttribute("class")).toContain("sticky bottom-0");
    expect(section.getAttribute("class")).toContain("h-11");
    expect(section.getAttribute("class")).not.toContain("fixed");
    expect(textOf(row.box)).not.toContain("Turn voice off");
  });
});

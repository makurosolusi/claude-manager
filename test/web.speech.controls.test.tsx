import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ClipPlayer, resetVoiceBrowser } from "../src/web/lib/voice.browser.ts";
import { openTabAudio, tabAudio } from "../src/web/lib/voice.unlock.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";
import { onSpeechPauseKey } from "../src/web/components/speech.buttons.tsx";
import { SpeechBar, SpeechControls } from "../src/web/components/speech.controls.tsx";
import { SubtitleBar } from "../src/web/components/subtitle.bar.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { MORE_SHORTCUTS } from "../src/web/lib/shortcuts.list.ts";
import { clipStarted, noteClipText, resetSubtitles } from "../src/web/lib/subtitle.store.ts";
import { addSpeechPlayer, getSpeech, onSpeechKey, pauseSpeech, resetSpeechStop, speechChanged, stopAllSpeech, useSpeech } from "../src/web/lib/voice.stop.ts";

// The bar with Pause, Go on and Stop (T-1141), and its key.

let on = false, held = false;
beforeEach(() => {
  resetSpeechStop();
  resetSubtitles();
  on = held = false;
  addSpeechPlayer({ active: () => on, stop: () => { const was = on; on = held = false; return was; }, pause: () => { held = true; }, resume: () => { held = false; }, paused: () => held, who: () => "m1" });
});
afterEach(() => { setCurrentLang("en"); resetSpeechStop(); resetSubtitles(); });
const speak = () => { on = true; speechChanged(); };
const bar = () => renderToStaticMarkup(<SpeechBar speech={getSpeech()} name="Kucing" />);
const textOf = (html: string) => html.replace(/<span class="invisible">.*?<\/span>/g, "").replace(/<[^>]+>/g, "|").split("|").filter(Boolean);

describe("the bar", () => {
  test("nothing speaks: nothing on the page", () => expect(renderToStaticMarkup(<SpeechControls />)).toBe(""));

  test("who speaks, Pause and Stop; paused: Go on", () => {
    speak();
    expect(textOf(bar())).toEqual(["Kucing is speaking", "Pause", "Stop"]);
    pauseSpeech();
    expect(textOf(bar())).toEqual(["Kucing is paused", "Go on", "Stop"]);
  });

  test("in Indonesian", () => {
    setCurrentLang("id");
    speak();
    expect(textOf(bar())).toEqual(["Kucing sedang berbicara", "Jeda", "Hentikan"]);
    pauseSpeech();
    expect(textOf(bar())).toEqual(["Kucing dijeda", "Lanjutkan", "Hentikan"]);
  });

  test("the subtitle bar carries the same buttons while something speaks, and none after", () => {
    noteClipText({ id: "c0", text: "First part.", turn: "t1", managerId: "m1" });
    clipStarted("c0", 1, () => 0);
    const subtitle = () => renderToStaticMarkup(<SubtitleBar box={{ current: null }} managerId="m1" />);
    speak();
    expect(subtitle()).toContain("Pause</button>");
    expect(subtitle()).toContain("Stop</button>");
    stopAllSpeech();
    expect(subtitle()).not.toContain("Stop</button>");
  });
});

describe("while the browser holds a clip back", () => {
  /** play() works only inside a gesture until it has worked once. */
  let gesture = false;
  let played: string[] = [];
  class GestureAudio {
    src = "";
    srcObject: unknown = null;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    private blessed = false;
    play(): Promise<void> {
      if (!this.blessed && !gesture) return Promise.reject(new DOMException("no", "NotAllowedError"));
      this.blessed = true;
      played.push(this.src);
      return Promise.resolve();
    }
    pause(): void {}
  }
  const g = globalThis as Record<string, unknown>;
  const savedAudio = g.Audio;
  let restoreDom: () => void;
  let root: Root;
  let box: HTMLElement;
  beforeEach(() => {
    restoreDom = installTinyDom();
    g.Audio = GestureAudio;
    played = [];
    resetVoiceBrowser();
  });
  afterEach(async () => {
    flushSync(() => root.unmount());
    resetVoiceBrowser();
    closeManagersSocket();
    await tick(); // React finishes its work while the page is still there
    g.Audio = savedAudio;
    restoreDom();
  });

  const tick = () => new Promise((r) => setTimeout(r, 5));
  /** What the document's capture listener does at a click or key (use.voice.seen.ts). */
  const click = async () => { gesture = true; openTabAudio(); gesture = false; await tick(); };
  const clips = () => played.filter((s) => s.startsWith("clip:"));
  function Bar({ name }: { name?: string }) {
    const speech = useSpeech();
    return speech.state === "idle" ? null : <SpeechBar speech={speech} name={name ?? "Rusa"} />;
  }
  /** The words on screen; class names hold ">", so the rows are walked instead of the markup cut apart. */
  type Row = { nodeType: number; nodeValue: string | null; childNodes: ArrayLike<Row>; getAttribute?: (k: string) => string | null };
  const textsOf = (n: Row): string[] => n.nodeType === 3 ? [n.nodeValue ?? ""] : n.getAttribute?.("class") === "invisible" ? [] : Array.from(n.childNodes).flatMap(textsOf);
  const shown = () => textsOf(box as unknown as Row).filter(Boolean);
  const draw = (name?: string) => flushSync(() => root.render(<Bar name={name} />));
  async function holdClip(name?: string): Promise<void> {
    box = tinyBox();
    root = createRoot(box);
    const player = new ClipPlayer({ audio: tabAudio(), fetchClip: async () => new Blob(["a"]), makeUrl: () => "clip:a", revoke: () => undefined });
    player.enqueue({ id: "a", managerId: "m1" });
    await tick();
    draw(name);
  }

  test("offers the click and Stop, and says nothing about speaking; after a click the bar is as usual", async () => {
    await holdClip();
    expect(shown()).toEqual(["Click to hear Rusa", "Stop"]);
    await click();
    draw();
    expect(clips()).toEqual(["clip:a"]);
    expect(shown()).toEqual(["Rusa is speaking", "Pause", "Stop"]);
  });

  test("in Indonesian, also for a manager whose name is not known", async () => {
    setCurrentLang("id");
    await holdClip("Manager Anda");
    expect(shown()).toEqual(["Klik untuk mendengar manager Anda", "Hentikan"]);
    await click();
    draw("Rusa");
    expect(shown()).toEqual(["Rusa sedang berbicara", "Jeda", "Hentikan"]);
  });

  test("an unknown manager in English", async () => {
    await holdClip("Your manager");
    expect(shown()).toEqual(["Click to hear your manager", "Stop"]);
  });

  test("Space on the button does not stop the reply, and the key press releases the sound", async () => {
    await holdClip();
    let taken = false;
    const target = { closest: (s: string) => (s.includes("button") ? {} : null) };
    onSpeechKey({ key: " ", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, defaultPrevented: false, target, preventDefault: () => { taken = true; }, stopPropagation: () => undefined } as unknown as KeyboardEvent);
    expect(taken).toBe(false);
    await click();
    expect(clips()).toEqual(["clip:a"]);
    expect(getSpeech().state).toBe("speaking");
  });

  test("Stop, by key or already on the press: nothing plays at a later click", async () => {
    await holdClip();
    press(box, "Stop");
    await click();
    draw();
    expect([clips(), shown(), getSpeech().state]).toEqual([[], [], "idle"]);
    flushSync(() => root.unmount());

    resetVoiceBrowser();
    await holdClip();
    pointerDown(box, "Stop");
    expect(getSpeech().state).toBe("idle");
    await click();
    expect(clips()).toEqual([]);
  });

  test("paused by the owner and held at once: the paused bar", async () => {
    await holdClip();
    pauseSpeech();
    draw();
    expect(shown()).toEqual(["Rusa is paused", "Go on", "Stop"]);
  });
});

/** The press on the button that says `text`, through the props React keeps on its element. */
function pointerDown(box: HTMLElement, text: string): void {
  type Node = { textContent: string | null; childNodes: ArrayLike<unknown> };
  const find = (n: Node): ((e: object) => void) | null => {
    const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { onPointerDown?: (e: object) => void } | undefined;
    if (props?.onPointerDown && n.textContent === text) return props.onPointerDown;
    for (const c of Array.from(n.childNodes)) { const hit = find(c as Node); if (hit) return hit; }
    return null;
  };
  const go = find(box as unknown as Node);
  if (!go) throw new Error(`nothing to press says "${text}"`);
  go({ button: 0 });
}

describe("Alt+Shift+P", () => {
  function press(over: Partial<KeyboardEvent> = {}): boolean {
    let taken = false;
    onSpeechPauseKey({ key: "∏", code: "KeyP", altKey: true, shiftKey: true, metaKey: false, ctrlKey: false, defaultPrevented: false, repeat: false, target: { tagName: "TEXTAREA" }, preventDefault: () => { taken = true; }, ...over } as unknown as KeyboardEvent);
    return taken;
  }
  test("pauses and goes on, also with the cursor in the message box; with nothing speaking the key is left alone", () => {
    expect(press()).toBe(false);
    speak();
    expect(press()).toBe(true);
    expect(getSpeech().state).toBe("paused");
    expect(press({ repeat: true })).toBe(false); // a held key is one press
    expect(press({ altKey: false })).toBe(false);
    expect(press()).toBe(true);
    expect(getSpeech().state).toBe("speaking");
  });
  test("is on the shortcuts sheet", () => expect(MORE_SHORTCUTS.map((s) => s.what)).toContain("Pause or go on with the reply being read aloud"));
});

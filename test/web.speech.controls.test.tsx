import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ClipPlayer, resetVoiceBrowser } from "../src/web/lib/voice.browser.ts";
import { openTabAudio, tabAudio } from "../src/web/lib/voice.unlock.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";
import { offAnswer, onSpeechPauseKey, SpeechButtons } from "../src/web/components/speech.buttons.tsx";
import { earMuted, earReads, resetReads, start } from "../src/web/lib/wake.reads.ts";
import { showSpoken, SpeechBar, SpeechControls } from "../src/web/components/speech.controls.tsx";
import { ChipBody } from "../src/web/components/speech.chip.tsx";
import { VoiceButton } from "../src/web/components/voice.button.tsx";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { onPassageAsked, resetPassage, setPassage, takeAsk } from "../src/web/lib/reading.follow.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { MORE_SHORTCUTS } from "../src/web/lib/shortcuts.list.ts";
import { clipStarted, noteClipText, resetSubtitles } from "../src/web/lib/subtitle.store.ts";
import { addSpeechPlayer, getSpeech, onSpeechKey, pauseSpeech, resetSpeechStop, speechChanged, useSpeech } from "../src/web/lib/voice.stop.ts";

// The line with Pause, Go on and Stop (T-1141), and its key. The message box's chip: web.speech.chip.test.tsx.

let on = false, held = false;
beforeEach(() => {
  resetSpeechStop();
  resetSubtitles();
  on = held = false;
  addSpeechPlayer({ active: () => on, stop: () => { const was = on; on = held = false; return was; }, pause: () => { held = true; }, resume: () => { held = false; }, paused: () => held, who: () => "m1" });
});
afterEach(() => { setCurrentLang("en"); resetSpeechStop(); resetSubtitles(); });
const speak = () => { on = true; speechChanged(); };
const bar = () => renderToStaticMarkup(<SpeechBar speech={getSpeech()} name="Kucing" onShow={() => undefined} />);
const textOf = (html: string) => html.replace(/<span class="invisible">.*?<\/span>/g, "").replace(/<[^>]+>/g, "|").split("|").filter(Boolean);

describe("the line", () => {
  test("nothing speaks: nothing on the page", () => expect(renderToStaticMarkup(<SpeechControls />)).toBe(""));

  test("who speaks, Pause and Stop; paused: Go on", () => {
    speak();
    expect(textOf(bar())).toEqual(["Kucing is speaking", "Show what is read", "Pause", "Stop"]);
    pauseSpeech();
    expect(textOf(bar())).toEqual(["Kucing is paused", "Show what is read", "Go on", "Stop"]);
  });

  test("in Indonesian", () => {
    setCurrentLang("id");
    speak();
    expect(textOf(bar())).toEqual(["Kucing sedang berbicara", "Tampilkan yang dibacakan", "Jeda", "Hentikan"]);
    pauseSpeech();
    expect(textOf(bar())).toEqual(["Kucing dijeda", "Tampilkan yang dibacakan", "Lanjutkan", "Hentikan"]);
  });

  describe("a press on its text", () => {
    const g = globalThis as Record<string, unknown>;
    const saved = g.location;
    const at = { hash: "" };
    beforeEach(() => { g.location = at; at.hash = "#/settings"; resetPassage(); });
    afterEach(() => { g.location = saved; resetPassage(); });
    const read = (msgId?: string) => { noteClipText({ id: "c0", text: "First part.", turn: "t1", managerId: "m1", msgId }); clipStarted("c0", 1, () => 0); };

    test("the message is not on the page: opens the speaker's chat at it", () => {
      read("msg_1");
      showSpoken("m1", { id: "m1", cwd: "/p" } as ManagerRow);
      const { path, params } = parseHash(at.hash);
      expect([path, params.get("chat"), params.get("root"), params.get("locate")]).toEqual(["/workspace", "m1", "/p", "msg:msg_1/"]);
      expect(takeAsk("msg_1")).toBe(true); // the chat goes to the passage once it is read there
    });
    test("an older host does not say which message: the chat alone", () => {
      read();
      showSpoken("m1");
      expect(at.hash).toBe("#/workspace?chat=m1");
    });
    test("it is on the page: the address stays, the chat is asked to go there", () => {
      read("msg_1");
      let asked = 0;
      const off = onPassageAsked(() => { asked++; });
      setPassage({ id: "c0", msgId: "msg_1", managerId: "m1", row: { isConnected: true } as HTMLElement, at: () => null });
      showSpoken("m1");
      expect([at.hash, asked]).toEqual(["#/settings", 1]);
      at.hash = "#/workspace?chat=m1&view=board"; // another view hides the chat's messages
      showSpoken("m1");
      expect(parseHash(at.hash).params.has("view")).toBe(false);
      off();
    });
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
    return speech.state === "idle" ? null : <SpeechBar speech={speech} name={name ?? "Rusa"} onShow={() => undefined} />;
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

  test("offers the click and Skip, and says nothing about speaking; after a click the bar is as usual", async () => {
    await holdClip();
    expect(shown()).toEqual(["Click to hear Rusa", "Skip"]);
    await click();
    draw();
    expect(clips()).toEqual(["clip:a"]);
    expect(shown()).toEqual(["Rusa is speaking", "Show what is read", "Pause", "Stop"]);
  });

  test("in Indonesian, also for a manager whose name is not known", async () => {
    setCurrentLang("id");
    await holdClip("Manager Anda");
    expect(shown()).toEqual(["Klik untuk mendengar manager Anda", "Lewati"]);
    await click();
    draw("Rusa");
    expect(shown()).toEqual(["Rusa sedang berbicara", "Tampilkan yang dibacakan", "Jeda", "Hentikan"]);
  });

  test("an unknown manager in English", async () => {
    await holdClip("Your manager");
    expect(shown()).toEqual(["Click to hear your manager", "Skip"]);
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

  test("Skip, by key or already on the press: nothing plays at a later click", async () => {
    await holdClip();
    press(box, "Skip");
    await click();
    draw();
    expect([clips(), shown(), getSpeech().state]).toEqual([[], [], "idle"]);
    flushSync(() => root.unmount());

    resetVoiceBrowser();
    await holdClip();
    pointerDown(box, "Skip");
    expect(getSpeech().state).toBe("idle");
    await click();
    expect(clips()).toEqual([]);
  });

  test("the chip offers Hear and Skip with today's sentence as its name; after a click, the bars and Pause", async () => {
    await holdClip();
    const chip = () => flushSync(() => root.render(<ChipBody speech={getSpeech()} name="Rusa" named={false} onShow={() => undefined} />));
    const names = (n: Row): string[] => [...(n.getAttribute?.("aria-label") ? [n.getAttribute("aria-label")!] : []), ...Array.from(n.childNodes).flatMap(names)];
    const labels = () => names(box as unknown as Row).filter((l) => l !== "Voice");
    chip();
    expect([labels(), shown().includes("Hear Rusa")]).toEqual([["Click to hear Rusa", "Skip"], true]);
    await click();
    chip();
    expect(labels()).toEqual(["Rusa is speaking. Show what is read", "Pause", "Stop"]);
  });

  test("paused by the owner and held at once: the paused bar", async () => {
    await holdClip();
    pauseSpeech();
    draw();
    expect(shown()).toEqual(["Rusa is paused", "Show what is read", "Go on", "Stop"]);
  });
});

describe("Turn voice off with the ear on (T-2782)", () => {
  const savedFetch = globalThis.fetch;
  const wait = async () => { await Bun.sleep(60); flushSync(() => undefined); };
  test("it mutes the ear like the speaker button, and Undo has it read again", async () => {
    const restoreDom = installTinyDom();
    const g = globalThis as Record<string, unknown>;
    const savedStorage = g.localStorage;
    const store = new Map<string, string>();
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const puts: boolean[] = [];
    let replies = false;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
      if (!String(url).includes("/voice/replies")) return Response.json({ error: "not found" }, { status: 404 });
      if (init?.method === "PUT") puts.push((replies = (JSON.parse(String(init.body)) as { on: boolean }).on));
      return Response.json({ state: { web: { m1: { on: replies, at: 1, by: "owner" } }, ready: true, why: null } });
    }) as unknown as typeof fetch;
    const toast = createRoot(tinyBox()), box = tinyBox(), bar = createRoot(box);
    try {
      start("m1");
      await wait();
      speak();
      flushSync(() => bar.render(<SpeechButtons />));
      await wait();
      press(box, "Turn voice off");
      await wait();
      expect([puts, earMuted()]).toEqual([[true, false], true]);
      flushSync(() => bar.unmount());
      flushSync(() => toast.render(<SpeechControls />));
      press(document.body, "Undo"); // notices land at the end of the page
      await wait();
      expect([puts.at(-1), earMuted(), earReads("m1")]).toEqual([true, false, true]);

      // The speaker button in the message box does the same while this manager speaks.
      offAnswer.set(null);
      const row = tinyBox(), voice = createRoot(row);
      flushSync(() => voice.render(<VoiceButton managerId="m1" canConverse={false} canSwitch working={false} send={() => undefined} onText={() => undefined} onLive={() => undefined} />));
      await wait();
      speak();
      press(row, "Voice replies: on, answers are read aloud");
      expect(getSpeech().state).toBe("idle"); // silent at once
      await wait();
      expect(puts.at(-1)).toBe(false);
      press(document.body, "Undo");
      await wait();
      expect(puts.at(-1)).toBe(true);
      flushSync(() => voice.unmount());
    } finally {
      offAnswer.set(null);
      flushSync(() => toast.unmount());
      resetReads();
      closeManagersSocket();
      await Bun.sleep(5);
      g.localStorage = savedStorage;
      globalThis.fetch = savedFetch;
      restoreDom();
    }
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

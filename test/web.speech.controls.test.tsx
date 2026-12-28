import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { onSpeechPauseKey } from "../src/web/components/speech.buttons.tsx";
import { SpeechBar, SpeechControls } from "../src/web/components/speech.controls.tsx";
import { SubtitleBar } from "../src/web/components/subtitle.bar.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { MORE_SHORTCUTS } from "../src/web/lib/shortcuts.list.ts";
import { clipStarted, noteClipText, resetSubtitles } from "../src/web/lib/subtitle.store.ts";
import { addSpeechPlayer, getSpeech, pauseSpeech, resetSpeechStop, speechChanged, stopAllSpeech } from "../src/web/lib/voice.stop.ts";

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
  test("is on the shortcuts sheet", () => expect(MORE_SHORTCUTS.map((s) => s.what)).toContain("Pause the voice, or go on"));
});

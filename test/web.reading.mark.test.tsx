// T-2748: the message being read aloud carries its own mark, and any finished answer can be read aloud. T-2815: no buttons on it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ReadAloud } from "../src/web/components/read.aloud.tsx";
import { ReadingMark } from "../src/web/components/reading.mark.tsx";
import { getPassage, resetPassage, takeAsk } from "../src/web/lib/reading.follow.ts";
import { useSpokenRow } from "../src/web/lib/reading.use.ts";
import { clipEnded, clipStarted, getSubtitle, noteClipText, resetSubtitles } from "../src/web/lib/subtitle.store.ts";
import { browserVoiceOn, resetVoiceBrowser, soundOn } from "../src/web/lib/voice.browser.ts";
import { addSpeechPlayer, getSpeech, pauseSpeech, resetSpeechStop, resumeSpeech, speechChanged } from "../src/web/lib/voice.stop.ts";

let on = false, held = false;
beforeEach(() => {
  resetSpeechStop(); resetSubtitles(); resetPassage();
  on = held = false;
  addSpeechPlayer({ active: () => on, stop: () => { const was = on; on = held = false; return was; }, pause: () => { held = true; }, resume: () => { held = false; }, paused: () => held, who: () => "m1" });
});
afterEach(() => { setCurrentLang("en"); resetSpeechStop(); resetSubtitles(); resetPassage(); });

let n = 0;
/** The voice begins a sentence of message `msgId`. */
const read = (msgId: string | undefined, text = "First part.") => {
  const id = `c${n++}`;
  noteClipText({ id, text, turn: "t1", managerId: "m1", msgId });
  on = true;
  clipStarted(id, 1, () => 0);
  speechChanged();
  return id;
};
const mark = (id: string) => renderToStaticMarkup(<ReadingMark id={id} />);

describe("the mark on a message", () => {
  test("only the message being read has one: a pulsing edge, and no button over the text", () => {
    expect(mark("a")).toBe("");
    read("a");
    const html = mark("a");
    for (const t of ['data-reading=""', "motion-safe:animate-pulse", "max-sm:"]) expect(html).toContain(t);
    expect(html).not.toContain("<button");
    expect(mark("b")).toBe("");
  });
  test("two messages in a turn: it goes from the first to the second, and stays between two sentences", () => {
    const first = read("a");
    clipEnded(first);
    on = false; speechChanged();
    expect(mark("a")).toContain("data-reading");
    read("b");
    expect([mark("a"), mark("b").includes("data-reading")]).toEqual(["", true]);
  });
  test("paused: the edge is grey and still", () => {
    read("a");
    expect(mark("a")).toContain("tone-info-border");
    pauseSpeech();
    expect(mark("a")).toContain("ring-border");
    for (const t of ["animate-pulse", "tone-info-border", "<button"]) expect(mark("a")).not.toContain(t);
  });
});

describe("on a page", () => {
  const g = globalThis as Record<string, unknown>;
  const kept = { fetch: g.fetch, IntersectionObserver: g.IntersectionObserver, MutationObserver: g.MutationObserver };
  let restore: () => void, root: Root, box: HTMLElement;
  let posts: { url: string; body: unknown }[] = [], answer: () => Response;
  const tick = () => new Promise((r) => setTimeout(r, 10));
  beforeEach(() => {
    restore = installTinyDom();
    class Never { observe() {} disconnect() {} }
    g.IntersectionObserver = g.MutationObserver = Never;
    const proto = Object.getPrototypeOf(tinyBox()) as object;
    Object.defineProperty(proto, "matches", { configurable: true, value: () => false });
    Object.defineProperty(proto, "parentElement", { configurable: true, get(this: { parentNode: unknown }) { return this.parentNode; } });
    posts = [];
    g.fetch = async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json({ csrf: "x", scopes: ["*"] });
      posts.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return answer();
    };
    box = tinyBox();
    root = createRoot(box);
  });
  afterEach(async () => {
    flushSync(() => root.unmount());
    await tick(); // React finishes its work while the page is still there
    const proto = Object.getPrototypeOf(tinyBox()) as { matches?: unknown; parentElement?: unknown };
    delete proto.matches;
    delete proto.parentElement;
    Object.assign(g, kept);
    restore();
  });

  test("the row is not drawn again for a sentence, and tells the chat where the passage is", () => {
    const rect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
    Object.assign(document, { createRange: () => ({ setStart() {}, setEnd() {}, getBoundingClientRect: () => rect, getClientRects: () => [] }) });
    let drawn = 0;
    const Row = ({ id }: { id: string }) => { drawn++; return <li><ReadingMark id={id} /><p>First part. Second part.</p></li>; };
    flushSync(() => root.render(<ol><Row id="a" /><Row id="b" /></ol>));
    flushSync(() => void read("a"));
    const second = flushSync(() => read("a", "Second part."));
    expect(drawn).toBe(2);
    expect(markupOf(box).match(/data-reading/g)).toHaveLength(1);
    expect(getPassage()).toMatchObject({ id: second, msgId: "a", managerId: "m1" });
    expect(getPassage()!.row.tagName).toBe("LI");
    // The next message: the mark moves, and the passage is on that message's row.
    flushSync(() => void read("b"));
    expect(markupOf(box).match(/data-reading/g)).toHaveLength(1);
    expect(getPassage()!.msgId).toBe("b");
    expect(getPassage()!.row as unknown).toBe(box.firstChild!.childNodes[1]);
  });

  const parts = [{ id: "a", text: "First part." }, { id: "b", text: "Second part." }];
  const label = () => markupOf(box).match(/aria-label="([^"]+)"/)?.[1];
  test("Read aloud sends the answer's parts; while it is read, the same button pauses and goes on", async () => {
    answer = () => Response.json({ spoken: true, why: null });
    flushSync(() => root.render(<ReadAloud managerId="m1" parts={parts} />));
    expect(label()).toBe("Read aloud");
    press(box, "Read aloud");
    await tick();
    expect(posts).toEqual([{ url: "/api/voice/read", body: { managerId: "m1", parts } }]);
    expect(takeAsk("b")).toBe(true); // the chat goes to it once it is read
    flushSync(() => void read("b"));
    expect(label()).toBe("Pause");
    flushSync(() => press(box, "Pause"));
    expect([getSpeech().state, label()]).toEqual(["paused", "Go on"]);
    flushSync(() => press(box, "Go on"));
    expect([getSpeech().state, label()]).toEqual(["speaking", "Pause"]);
  });
  test("a refusal says why, in the host's words or our own", async () => {
    answer = () => Response.json({ spoken: false, why: "The voice is not installed." });
    flushSync(() => root.render(<ReadAloud managerId="m1" parts={parts} />));
    press(box, "Read aloud");
    await tick();
    expect(markupOf(box)).toContain("The voice is not installed.");
    expect(takeAsk("a")).toBe(false); // a later reply does not move the view
    answer = () => Response.json({ spoken: false, why: null });
    press(box, "Read aloud");
    await tick();
    expect(markupOf(box)).toContain("This answer could not be read aloud.");
  });
  test("voice switched off here: a press wants sound without turning the switch, a refused one no longer does", async () => {
    const store = g.localStorage;
    g.localStorage = { getItem: () => "off", setItem: () => { throw new Error("the switch was changed"); } };
    try {
      resetVoiceBrowser();
      answer = () => Response.json({ spoken: true, why: null });
      flushSync(() => root.render(<ReadAloud managerId="m1" parts={parts} />));
      press(box, "Read aloud");
      await tick();
      expect([soundOn(), browserVoiceOn()]).toEqual([true, false]);
      resetVoiceBrowser();
      for (const refused of [() => Response.json({ spoken: false, why: "No voice." }), () => new Response("no", { status: 500 })]) {
        answer = refused;
        press(box, "Read aloud");
        await tick();
        expect(markupOf(box)).toContain('role="alert"');
        expect(soundOn()).toBe(false);
      }
    } finally {
      resetVoiceBrowser();
      g.localStorage = store;
    }
  });
  test("a request that fails shows it too, and the button works again", async () => {
    answer = () => new Response("no", { status: 500 });
    flushSync(() => root.render(<ReadAloud managerId="m1" parts={parts} />));
    press(box, "Read aloud");
    await tick();
    expect(markupOf(box)).toContain('role="alert"');
    expect(markupOf(box)).not.toContain("disabled=");
  });

  test("a host that does not name the message: found by its words, in its own manager's chat only", () => {
    const row = { textContent: "All the tests pass now, and the build is green.", dataset: { move: "a" } };
    const chat = { current: { querySelectorAll: () => [row] } as unknown as HTMLElement };
    const Chat = ({ id }: { id: string }) => { useSpokenRow(chat, id); return null; };
    flushSync(() => root.render(<Chat id="m2" />));
    flushSync(() => void read(undefined, "All the tests pass now"));
    expect(getSubtitle().cur?.msgId).toBeUndefined();
    flushSync(() => root.render(<Chat id="m1" />));
    flushSync(() => void read(undefined, "the build is green"));
    expect(getSubtitle().cur?.msgId).toBe("a");
    resumeSpeech();
  });
});

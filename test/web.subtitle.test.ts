import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { ClipPlayer, onVoiceEvent, resetVoiceBrowser, type AudioLike, type VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { clipEnded, clipStarted, getSubtitle, LINGER_MS, lineWaits, noteClipText, placeLine, resetSubtitles, STOPPED_MS, subtitleStopped } from "../src/web/lib/subtitle.store.ts";
import { probes, spokenIndex } from "../src/web/lib/subtitle.scroll.ts";
import { COMMA_PAUSE, estimateDuration, FALLBACK_CHARS_PER_SEC, splitWords, STOP_PAUSE, WORD_GAP, wordAt, wordTimes } from "../src/web/lib/subtitle.timing.ts";

const memoryStorage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, window: g.window };
beforeEach(() => { g.localStorage = memoryStorage(); g.window = { dispatchEvent: () => true }; resetSubtitles(); resetVoiceBrowser(); });
afterEach(() => { resetSubtitles(); resetVoiceBrowser(); g.localStorage = saved.localStorage; g.window = saved.window; });

const clip = (id: string, text: string, turn = "t1", managerId = "m1") => noteClipText({ id, text, turn, managerId });

describe("word timing estimate", () => {
  test("the clip's length is shared by word length plus a gap, with longer pauses after a comma and a sentence end", () => {
    const t = wordTimes("Hi there, friend. Ok", 10);
    const units = [2 + WORD_GAP, 6 + WORD_GAP + COMMA_PAUSE, 7 + WORD_GAP + STOP_PAUSE, 2 + WORD_GAP];
    const per = 10 / units.reduce((a, b) => a + b, 0);
    expect(t.map((w) => w.word)).toEqual(["Hi", "there,", "friend.", "Ok"]);
    expect(t[0]!.start).toBe(0);
    expect(t[0]!.end).toBeCloseTo(2 * per);
    expect(t[1]!.start).toBeCloseTo(units[0]! * per);
    expect(t[2]!.start).toBeCloseTo((units[0]! + units[1]!) * per);
    expect(t[3]!.start + units[3]! * per).toBeCloseTo(10); // the last word's pause ends with the clip
    expect(t[1]!.end - t[1]!.start).toBeCloseTo(t[2]!.end - t[2]!.start - per); // speaking time follows the characters only
  });

  test("nothing to time: no words, or a clip without length", () => {
    expect(wordTimes("   ", 3)).toEqual([]);
    expect(wordTimes("Hello", 0)).toEqual([]);
    expect(wordTimes("Hello", NaN)).toEqual([]);
    expect(splitWords(" a  b\nc ")).toEqual(["a", "b", "c"]);
    expect(estimateDuration("x".repeat(FALLBACK_CHARS_PER_SEC * 2))).toBe(2);
  });

  test("the lit word moves with the clock and stays on a word through the pause after it", () => {
    const t = wordTimes("One, two three.", 6);
    expect(wordAt(t, -0.1)).toBe(-1);
    expect(wordAt(t, 0)).toBe(0);
    expect(wordAt(t, t[0]!.end + 0.01)).toBe(0); // the comma's pause
    expect(wordAt(t, t[1]!.start)).toBe(1);
    expect(wordAt(t, t[2]!.start + 0.01)).toBe(2);
    expect(wordAt(t, 99)).toBe(2);
    expect(wordAt([], 1)).toBe(-1);
    const seen = [0, 1, 2, 3, 4, 5, 6].map((s) => wordAt(t, s));
    expect(seen).toEqual([...seen].sort((a, b) => a - b)); // never moves back
  });
});

describe("subtitle state", () => {
  test("a clip that starts shows its own text, timed on its length and lit by its clock", () => {
    clip("c0", "Build is green now.");
    let now = 0;
    clipStarted("c0", 4, () => now);
    const s = getSubtitle();
    expect(s.cur?.text).toBe("Build is green now.");
    expect(wordAt(s.cur!.times, s.cur!.clock!())).toBe(0);
    now = 3.9;
    expect(wordAt(s.cur!.times, s.cur!.clock!())).toBe(3);
    clipEnded("c0");
    expect(getSubtitle().cur?.clock).toBeNull(); // the sentence stays a moment, no word lit
    expect(getSubtitle().cur?.text).toBe("Build is green now.");
  });

  test("an unknown clip length falls back to the text's estimate", () => {
    clip("c0", "Short one.");
    clipStarted("c0", NaN, () => 0);
    expect(getSubtitle().cur!.times.at(-1)!.end).toBeLessThan(estimateDuration("Short one."));
    expect(getSubtitle().cur!.times.length).toBe(2);
  });

  test("the line knows its message: from the frame, else once it was found on the page", () => {
    noteClipText({ id: "c0", text: "First sentence.", managerId: "m1", turn: "t1", msgId: "msg_1" });
    clip("c1", "Second sentence.");
    clipStarted("c0", 2, () => 0);
    placeLine("c0", "msg_9"); // the host's word stands
    expect(getSubtitle().cur?.msgId).toBe("msg_1");
    clipStarted("c1", 2, () => 0);
    expect(getSubtitle().cur?.msgId).toBeUndefined();
    placeLine("c0", "msg_1"); // late, for another clip
    expect(getSubtitle().cur?.msgId).toBeUndefined();
    placeLine("c1", "msg_2");
    expect(getSubtitle().cur?.msgId).toBe("msg_2");
  });

  test("200 sentences announced before the first plays: the first and the last both mark their message", () => {
    for (let i = 1; i <= 200; i++) noteClipText({ id: `s${i}`, text: `Sentence ${i}.`, turn: "t1", msgId: `msg_${i}` });
    clipStarted("s1", 2, () => 0);
    expect(getSubtitle().cur).toMatchObject({ id: "s1", msgId: "msg_1" });
    clipStarted("s200", 2, () => 0);
    expect(getSubtitle().cur).toMatchObject({ id: "s200", msgId: "msg_200" });
  });

  test("once a newer turn is read the older turn's texts are gone; one without a turn, and a turn that waits behind, stay", () => {
    clip("a0", "Old one.", "t1");
    clip("a1", "Old two.", "t1");
    noteClipText({ id: "loose", text: "No turn." });
    clip("b0", "New one.", "t2");
    clip("a2", "Old three.", "t1");
    clipStarted("a1", 2, () => 0); // the older turn goes on: the newer one waits behind it
    clipStarted("b0", 2, () => 0);
    for (const id of ["a0", "a2"]) clipStarted(id, 2, () => 0);
    expect(getSubtitle().cur?.id).toBe("b0");
    clipStarted("loose", 2, () => 0);
    expect(getSubtitle().cur?.id).toBe("loose");
  });

  test("Stop forgets every text that waits; a stop that stopped nothing keeps them", () => {
    clip("a0", "One.");
    clip("a1", "Two.");
    subtitleStopped(false);
    clipStarted("a0", 2, () => 0);
    expect(getSubtitle().cur?.id).toBe("a0");
    resetSubtitles();
    clip("b0", "One.");
    clip("b1", "Two.");
    subtitleStopped(true); // also with no line shown yet
    for (const id of ["b0", "b1"]) clipStarted(id, 2, () => 0);
    expect(getSubtitle().cur).toBeNull();
  });

  test("a newer turn that cuts the older one replaces its line", () => {
    clip("a0", "Old reply.", "t1");
    clip("b0", "New reply.", "t2");
    clipStarted("a0", 2, () => 0);
    clipStarted("b0", 2, () => 0);
    expect(getSubtitle().cur).toMatchObject({ id: "b0", turn: "t2", text: "New reply." });
    clipEnded("a0"); // the older clip's late end does not touch the new line
    expect(getSubtitle().cur?.clock).not.toBeNull();
  });

  describe("how long the line stays", () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); lineWaits(() => false); });
    const line = () => getSubtitle().cur?.text ?? null;
    const play = (id: string, at: number, text = "A reply.") => { clip(id, text, id); clipStarted(id, 4, () => at); };

    test("stopped for good: half a second, also when the player's own end comes later; the next reply shows as usual", () => {
      play("a", 1);
      subtitleStopped(true);
      clipEnded("a");
      jest.advanceTimersByTime(STOPPED_MS - 1);
      expect(line()).toBe("A reply."); // the Stop button stays between press and release
      jest.advanceTimersByTime(1);
      expect(line()).toBeNull();
      play("b", 0, "The next one.");
      jest.advanceTimersByTime(LINGER_MS * 2);
      expect(line()).toBe("The next one.");
    });

    test("a new reply within the half second is not taken away", () => {
      play("a", 1);
      subtitleStopped(true);
      play("b", 0, "The next one.");
      jest.advanceTimersByTime(LINGER_MS);
      expect(line()).toBe("The next one.");
    });

    test("ended by itself: six seconds, also when the conversation is ended meanwhile", () => {
      play("a", 3.95);
      clipEnded("a");
      subtitleStopped(false);
      jest.advanceTimersByTime(LINGER_MS - 1);
      expect(line()).toBe("A reply.");
      jest.advanceTimersByTime(1);
      expect(line()).toBeNull();
    });

    test("the last clip of an ended turn goes after half a second; one with more to come waits", () => {
      clip("a0", "One.");
      clip("a1", "Two.");
      noteClipText({ id: "e", text: "", end: true, turn: "t1" });
      clipStarted("a0", 4, () => 3.95);
      clipEnded("a0");
      jest.advanceTimersByTime(STOPPED_MS * 2);
      expect(line()).toBe("One.");
      clipStarted("a1", 4, () => 3.95);
      clipEnded("a1");
      jest.advanceTimersByTime(STOPPED_MS);
      expect(line()).toBeNull();
    });

    test("paused between two sentences: the line waits with it", () => {
      let paused = true;
      lineWaits(() => paused);
      play("a", 3.95);
      clipEnded("a");
      jest.advanceTimersByTime(LINGER_MS * 3);
      expect(line()).toBe("A reply.");
      paused = false;
      jest.advanceTimersByTime(LINGER_MS);
      expect(line()).toBeNull();
    });

    test("cut in the middle: a pause keeps the line, ending the talk then takes it away", () => {
      play("a", 1);
      clipEnded("a");
      jest.advanceTimersByTime(STOPPED_MS * 2);
      expect(line()).toBe("A reply.");
      subtitleStopped(false); // nothing plays any more
      jest.advanceTimersByTime(STOPPED_MS);
      expect(line()).toBeNull();
    });
  });

  test("a clip with no text (a preview, an end frame) shows nothing", () => {
    noteClipText({ id: "e", text: "", end: true, turn: "t1" });
    clipStarted("e", 1, () => 0);
    clipStarted("preview", 1, () => 0);
    expect(getSubtitle().cur).toBeNull();
  });
});

describe("live frames feed the subtitles", () => {
  test("a live frame's text is shown when the shared player plays its clip, and ended after", async () => {
    let ended: (() => void) | null = null;
    const audio: AudioLike = { src: "", onended: null, onerror: null, currentTime: 1, duration: 2, play: async () => { ended = () => audio.onended?.(new Event("ended")); } };
    const player = new ClipPlayer({ audio, fetchClip: async () => new Blob(["x"]), makeUrl: () => "blob:x", revoke: () => undefined });
    const ev: VoiceEvent = { type: "voice", id: "c0", text: "Tests pass.", at: 1, turn: "t1", seq: 0, managerId: "m1" };
    onVoiceEvent(ev, { visible: true, enqueue: (c) => player.enqueue(c), toast: () => undefined });
    await new Promise((r) => setTimeout(r, 5));
    const s = getSubtitle();
    expect(s.cur?.text).toBe("Tests pass.");
    expect(wordAt(s.cur!.times, s.cur!.clock!())).toBe(1); // 1 s into a 2 s clip: the second word
    ended!();
    await new Promise((r) => setTimeout(r, 5));
    expect(getSubtitle().cur?.clock).toBeNull();
  });
});

describe("finding the message being read", () => {
  test("the last text holding the clip's first or last words", () => {
    const texts = ["Hello there.", "The **build** is green now, and the tests pass. Next I deploy it to staging.", "Unrelated."];
    expect(spokenIndex(texts, "The build is green now, and the tests pass.")).toBe(1);
    expect(spokenIndex(texts, "Okay. Next I deploy it to staging.")).toBe(1); // a spoken lead before the words: the end still matches
    expect(spokenIndex(texts, "Nothing like it here at all")).toBe(-1);
    expect(spokenIndex(texts, "")).toBe(-1);
    expect(probes("A b")).toEqual(["a b"]);
  });
});

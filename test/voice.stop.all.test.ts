import { beforeEach, describe, expect, test } from "bun:test";
import { BARGE } from "../src/web/lib/conversation.bargein.ts";
import { CONV } from "../src/web/lib/conversation.vad.ts";
import { ClipPlayer, onVoiceEvent, type AudioLike, type VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { interruptConversation, resetAppConversation } from "../src/web/lib/conversation.app.ts";
import { getSubtitle, noteClipText, resetSubtitles, STOPPED_MS } from "../src/web/lib/subtitle.store.ts";
import { getSpeech, holdForLine, onSpeechChange, onSpeechKey, pauseSpeech, resetSpeechStop, resumeSpeech, speechActive, stopAllSpeech } from "../src/web/lib/voice.stop.ts";
import { advance, deliver, fx, LOUD, M, QUIET, setup, speak, useConversationFakes } from "./conversation.harness.ts";

// One "stop all speech now" for the tab (T-877). The owner talked over Central's reply and the conversation cut its own reply, but the
// sound went on: a tab has more than one player (the conversation's AudioContext and the app-wide clip player that plays every spoken
// reply a conversation does not take, in this tab and in each of the owner's other tabs), the cut reached only the conversation's, and
// the host went on making and announcing the rest of the reply.

useConversationFakes();

let told = 0;
beforeEach(() => {
  told = 0;
  resetSpeechStop(async () => { told++; });
  resetAppConversation();
  fx.settings = [{ key: "speech.cues.set", value: "soft" }]; // talk-over on (the default)
});

/** An <audio> stand-in that plays until it is paused (or the test ends it). */
function fakeAudio() {
  const a = { src: "", paused: true, plays: 0, onended: null, onerror: null,
    play() { a.paused = false; a.plays++; return Promise.resolve(); }, pause() { a.paused = true; } } as AudioLike & { paused: boolean; plays: number; pause(): void };
  return a;
}
/** The app-wide clip player, as useVoiceClips makes it. */
function appPlayer() {
  const audio = fakeAudio();
  const player = new ClipPlayer({ audio, fetchClip: async () => new Blob(["mp3"]), makeUrl: () => "blob:x", revoke: () => {} });
  return { audio, player };
}
const part = (id: string, seq: number, turn = "t1"): VoiceEvent => ({ type: "voice", id, text: "the build passed and the release is ready", at: 1, managerId: M, turn, seq });

describe("every interrupt stops every player", () => {
  test("a reply playing in the app-wide player (no conversation) stops on a tap on the companion or the subtitle bar", async () => {
    const { audio, player } = appPlayer();
    player.enqueue(part("a0", 0));
    player.enqueue(part("a1", 1));
    await advance(0);
    expect(audio.paused).toBe(false);
    expect(interruptConversation()).toBe(true);
    expect(audio.paused).toBe(true);
    await advance(0);
    expect(audio.plays).toBe(1); // the rest of the reply is dropped
    player.enqueue(part("a2", 2)); // a late clip of the cut reply
    await advance(0);
    expect(audio.plays).toBe(1);
    expect(told).toBe(1); // the host stops making the rest
  });

  test("Space while a plain spoken reply plays stops it; Space with nothing playing is left alone", async () => {
    const { audio, player } = appPlayer();
    const key = (k: string) => { let prevented = false; onSpeechKey({ key: k, defaultPrevented: false, target: null, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false,
      preventDefault: () => { prevented = true; }, stopPropagation: () => {} } as unknown as KeyboardEvent); return prevented; };
    expect(key(" ")).toBe(false);
    player.enqueue("p1");
    await advance(0);
    expect(speechActive()).toBe(true);
    expect(key(" ")).toBe(true);
    expect(audio.paused).toBe(true);
    expect(speechActive()).toBe(false);
  });

  test("talking over the conversation's reply also stops the app-wide player and tells the host", async () => {
    const { audio, player } = appPlayer();
    const h = setup();
    h.c.start();
    await advance(0);
    await speak();
    deliver(part("c0", 0));
    deliver(part("c1", 1));
    player.enqueue("x0"); // a clip the conversation did not take, playing in the same tab
    await advance(0);
    expect(h.state()).toBe("speaking");
    expect(audio.paused).toBe(false);
    fx.level = LOUD;
    await advance(BARGE.TRIGGER_MS + BARGE.CONFIRM_MS + 3 * CONV.TICK_MS);
    expect(h.state()).toBe("hearing");
    expect(fx.sources[0]!.stopped).toBe(true); // sustained speech through the duck cuts at once, with no wait for his words
    expect(audio.paused).toBe(true);
    expect(told).toBe(0); // it may be nothing of his
    fx.level = QUIET;
    await advance(CONV.END_SILENCE_MS + 200);
    expect(told).toBe(1);
    expect(audio.plays).toBe(1); // his words: it does not come back
    h.c.stop();
  });

  test("a sound without words over the reply: the app-wide player goes on with it, unless he paused it himself", async () => {
    for (const byHim of [false, true]) {
      const { audio, player } = appPlayer();
      const h = setup();
      fx.transcript = "hello there";
      h.c.start();
      await advance(0);
      await speak();
      deliver(part(`c0${byHim}`, 0, `t${byHim}`));
      player.enqueue("x0");
      await advance(0);
      fx.transcript = "";
      fx.level = LOUD;
      await advance(BARGE.TRIGGER_MS + BARGE.CONFIRM_MS + 3 * CONV.TICK_MS);
      expect(h.state()).toBe("hearing");
      expect(audio.paused).toBe(true);
      if (byHim) pauseSpeech();
      fx.level = QUIET;
      await advance(CONV.END_SILENCE_MS + 200);
      expect(h.state()).toBe("speaking");
      expect(audio.paused).toBe(byHim);
      if (byHim) resumeSpeech();
      await advance(0);
      expect(audio.paused).toBe(false);
      expect(told).toBe(0);
      h.c.stop();
      player.dispose();
    }
  });

  test("the host's stop frame (the owner cut the reply in another tab) stops this tab's players without telling the host back", async () => {
    const { audio, player } = appPlayer();
    player.enqueue(part("a0", 0));
    await advance(0);
    onVoiceEvent({ type: "voice", id: "s1", text: "", at: 2, end: true, stop: true }, { visible: true, enqueue: (c) => player.enqueue(c), toast: () => {} });
    expect(audio.paused).toBe(true);
    expect(told).toBe(0);
    player.enqueue(part("a1", 1)); // the cut reply's late clip
    await advance(0);
    expect(audio.plays).toBe(1);
  });

  test("the mark of a stopped reply goes within a second", async () => {
    resetSubtitles();
    const { player } = appPlayer();
    noteClipText({ id: "a0", text: "the build passed", managerId: M, turn: "t1" });
    player.enqueue(part("a0", 0));
    await advance(0);
    expect(getSubtitle().cur?.text).toBe("the build passed");
    stopAllSpeech();
    await advance(STOPPED_MS - 100);
    expect(getSubtitle().cur?.text).toBe("the build passed");
    await advance(200);
    expect(getSubtitle().cur).toBeNull();
  });

  test("waiting for the first lease is not a pause; losing it later is, and so is his own", async () => {
    const { audio, player } = appPlayer();
    const seen: string[] = [];
    const off = onSpeechChange(() => seen.push(getSpeech().state));
    holdForLine(true); // asked for the voice, no answer yet
    player.enqueue(part("a0", 0));
    await advance(0);
    expect([audio.plays, getSpeech().state]).toEqual([0, "speaking"]);
    holdForLine(false);
    await advance(0);
    expect([audio.paused, seen]).toEqual([false, ["speaking"]]);
    holdForLine(true); // the line is lost
    expect(getSpeech().state).toBe("paused");
    holdForLine(false);
    expect(pauseSpeech()).toBe(true);
    expect(getSpeech().state).toBe("paused");
    stopAllSpeech();
    holdForLine(true);
    player.enqueue(part("b0", 0, "t2"));
    expect(getSpeech().state).toBe("speaking"); // the next reading starts afresh
    expect(pauseSpeech()).toBe(true);
    expect(getSpeech().state).toBe("paused");
    off();
  });

  test("a newer reply after the cut plays", async () => {
    const { audio, player } = appPlayer();
    player.enqueue(part("a0", 0));
    await advance(0);
    expect(stopAllSpeech()).toBe(true);
    expect(stopAllSpeech()).toBe(false); // nothing plays any more
    player.enqueue(part("b0", 0, "t2"));
    await advance(0);
    expect(audio.plays).toBe(2);
    expect(audio.paused).toBe(false);
  });
});

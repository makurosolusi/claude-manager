import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BARGE } from "../src/web/lib/conversation.bargein.ts";
import { CONV } from "../src/web/lib/conversation.vad.ts";
import { resetAppConversation } from "../src/web/lib/conversation.app.ts";
import { ClipPlayer, type AudioLike, type VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { SEQ_WAIT_MS } from "../src/web/lib/voice.queue.ts";
import { getSpeech, pauseSpeech, resetSpeechStop, resumeSpeech, stopAllSpeech } from "../src/web/lib/voice.stop.ts";
import { advance, Ctx, deliver, fx, LOUD, M, openMic, QUIET, recording, setup, speak, useConversationFakes } from "./conversation.harness.ts";

// Pause and go on for a voice that speaks (T-1141), in the app-wide clip player and in a conversation. No sound: fake players only.

useConversationFakes();

let told = 0;
beforeEach(() => {
  told = 0;
  resetSpeechStop(async () => { told++; });
  resetAppConversation();
});

/** An <audio> stand-in: `log` holds what was started, `end()` lets the clip run out. It keeps its place over a pause, like the real one. */
function appPlayer(fetchClip: (id: string) => Promise<Blob | null> = async (id) => Object.assign(new Blob([id]), { id })) {
  const log: string[] = [];
  let loaded = "";
  const a = { src: "", paused: true, currentTime: 0, onended: null, onerror: null,
    play() { if (a.src !== loaded) { loaded = a.src; a.currentTime = 0; } a.paused = false; log.push(`${a.src}@${a.currentTime}`); return Promise.resolve(); },
    pause() { a.paused = true; } } as AudioLike & { paused: boolean; currentTime: number };
  const player = new ClipPlayer({ audio: a, fetchClip, makeUrl: (b) => (b as Blob & { id: string }).id, revoke: () => {} });
  return { a, log, player, end: async () => { a.paused = true; a.onended?.(new Event("ended")); await advance(0); } };
}
const part = (id: string, seq: number, turn = "t1", managerId = M): VoiceEvent => ({ type: "voice", id, text: "the build passed and the release is ready", at: 1, managerId, turn, seq });
const endOf = (seq: number, turn = "t1", managerId = M): VoiceEvent => ({ ...part(`end-${turn}`, seq, turn, managerId), text: "", end: true });

describe("a spoken reply outside a conversation", () => {
  test("paused in the middle of a sentence it goes on from the same place, and nothing is lost or said twice", async () => {
    const p = appPlayer();
    for (const c of [part("a0", 0), part("a1", 1), endOf(2)]) p.player.enqueue(c);
    await advance(0);
    expect(getSpeech()).toEqual({ state: "speaking", managerId: M });
    p.a.currentTime = 1.5;
    expect(pauseSpeech()).toBe(true);
    expect(p.a.paused).toBe(true);
    expect(getSpeech()).toEqual({ state: "paused", managerId: M });
    await advance(60_000);
    expect(p.log).toEqual(["a0@0"]);
    expect(resumeSpeech()).toBe(true);
    await advance(0);
    expect(p.log).toEqual(["a0@0", "a0@1.5"]);
    expect(getSpeech().state).toBe("speaking");
    await p.end();
    await p.end();
    expect(p.log).toEqual(["a0@0", "a0@1.5", "a1@0"]);
    expect(getSpeech().state).toBe("idle");
    expect(told).toBe(0); // the host goes on making the reply
  });

  test("paused between two sentences, a late clip waits behind it; without a pause the wait shows only for a moment", async () => {
    const p = appPlayer();
    p.player.enqueue(part("a0", 0));
    await advance(0);
    await p.end(); // the next sentence is still being made
    expect(getSpeech().state).toBe("speaking");
    pauseSpeech();
    await advance(60_000);
    expect(getSpeech().state).toBe("paused");
    p.player.enqueue(part("a1", 1));
    await advance(0);
    expect(p.log).toEqual(["a0@0"]);
    resumeSpeech();
    await advance(0);
    expect(p.log).toEqual(["a0@0", "a1@0"]);
    await p.end();
    await advance(SEQ_WAIT_MS);
    expect(getSpeech().state).toBe("idle"); // an end frame that never came does not keep the bar up
  });

  test("clips that come during a pause play in their order after it", async () => {
    const p = appPlayer();
    p.player.enqueue(part("a0", 0));
    await advance(0);
    pauseSpeech();
    for (const c of [part("a2", 2), part("a1", 1), endOf(3)]) p.player.enqueue(c);
    await advance(0);
    resumeSpeech();
    for (let i = 0; i < 3; i++) await p.end();
    expect(p.log.map((l) => l.split("@")[0])).toEqual(["a0", "a0", "a1", "a2"]);
  });

  test("paused before the clip was fetched, it starts only at go on", async () => {
    let give!: () => void;
    const gate = new Promise<void>((r) => { give = r; });
    const p = appPlayer(async (id) => { await gate; return Object.assign(new Blob([id]), { id }); });
    p.player.enqueue(part("a0", 0));
    await advance(0);
    pauseSpeech();
    give();
    await advance(0);
    expect(p.log).toEqual([]);
    resumeSpeech();
    await advance(0);
    expect(p.log).toEqual(["a0@0"]);
  });

  test("a pause before the browser said the clip started is no blocked sound: the clip still plays on", async () => {
    let refuse!: (e: Error) => void;
    const p = appPlayer();
    const real = p.a.play.bind(p.a);
    p.a.play = () => { void real(); return new Promise((_, no) => { refuse = no; }); };
    p.player.enqueue(part("a0", 0));
    await advance(0);
    pauseSpeech();
    refuse(new Error("AbortError")); // what a real element answers to pause() during play()
    p.a.play = real;
    await advance(0);
    expect(getSpeech().state).toBe("paused");
    resumeSpeech();
    await advance(0);
    expect(p.log).toEqual(["a0@0", "a0@0"]);
  });

  test("a newer answer waits, paused, until go on; then the sentence ends and the newer one plays instead of the rest", async () => {
    const p = appPlayer();
    p.player.enqueue(part("a0", 0));
    p.player.enqueue(part("a1", 1));
    await advance(0);
    pauseSpeech();
    p.player.enqueue(part("b0", 0, "t2", "m2"));
    await advance(60_000);
    expect(p.log).toEqual(["a0@0"]);
    expect(getSpeech()).toEqual({ state: "paused", managerId: M });
    resumeSpeech();
    await p.end();
    expect(p.log).toEqual(["a0@0", "a0@0", "b0@0"]);
    expect(getSpeech()).toEqual({ state: "speaking", managerId: "m2" });
  });

  test("stop while paused ends the rest of this answer; the next answer speaks as usual", async () => {
    const p = appPlayer();
    p.player.enqueue(part("a0", 0));
    p.player.enqueue(part("a1", 1));
    await advance(0);
    pauseSpeech();
    expect(stopAllSpeech()).toBe(true);
    expect(told).toBe(1);
    expect(getSpeech().state).toBe("idle");
    p.player.enqueue(part("a2", 2)); // still being made when he stopped
    await advance(0);
    expect(p.log).toEqual(["a0@0"]);
    p.player.enqueue(part("b0", 0, "t2"));
    await advance(0);
    expect(p.log).toEqual(["a0@0", "b0@0"]);
    expect(getSpeech().state).toBe("speaking");
  });

  test("two players: both hold and go on, and one with nothing to say holds back a new answer until go on", async () => {
    const p = appPlayer(), q = appPlayer(), idle = appPlayer();
    p.player.enqueue(part("a0", 0));
    q.player.enqueue("x0");
    await advance(0);
    pauseSpeech();
    expect([p.a.paused, q.a.paused]).toEqual([true, true]);
    idle.player.enqueue(part("c0", 0, "t9", "m9"));
    await advance(0);
    expect(idle.log).toEqual([]);
    resumeSpeech();
    await advance(0);
    expect([p.a.paused, q.a.paused, idle.a.paused]).toEqual([false, false, false]);
  });

  test("the paused player goes away (the conversation ended): the others are not held for ever", async () => {
    const p = appPlayer(), idle = appPlayer();
    p.player.enqueue(part("a0", 0));
    await advance(0);
    pauseSpeech();
    p.player.dispose();
    expect(getSpeech().state).toBe("idle");
    idle.player.enqueue(part("c0", 0, "t9", "m9"));
    await advance(0);
    expect(idle.log).toEqual(["c0@0"]);
  });

  test("nothing speaks: pause and go on do nothing", () => {
    expect([pauseSpeech(), resumeSpeech()]).toEqual([false, false]);
  });
});

describe("in a conversation", () => {
  beforeEach(() => { Object.defineProperty(Ctx.prototype, "currentTime", { configurable: true, get: () => fx.now / 1000 }); });
  afterEach(() => { delete (Ctx.prototype as unknown as Record<string, unknown>).currentTime; });

  async function speaking() {
    const h = setup();
    h.c.start();
    await advance(0);
    await speak();
    deliver(part("c0", 0));
    deliver(part("c1", 1));
    deliver(endOf(2));
    await advance(0);
    expect(h.state()).toBe("speaking");
    return h;
  }

  test("a pause keeps the sentence's place and takes no silence for his turn; go on plays the rest, then he has the turn", async () => {
    const h = await speaking();
    await advance(400);
    pauseSpeech();
    expect(getSpeech()).toEqual({ state: "paused", managerId: M });
    expect(fx.sources).toHaveLength(1);
    expect(fx.sources[0]!.stopped).toBe(true);
    fx.level = LOUD; await advance(2000);
    fx.level = QUIET; await advance(60_000);
    expect(openMic()).toBeNull();
    expect(h.sent).toEqual(["hello there"]);
    expect(fx.sources).toHaveLength(1);
    expect(h.state()).toBe("speaking");
    resumeSpeech();
    await advance(0);
    expect(fx.sources).toHaveLength(2);
    expect(fx.sources[1]!.from).toBeCloseTo(0.4);
    fx.sources[1]!.onended!();
    await advance(0);
    expect(fx.sources).toHaveLength(3);
    fx.sources[2]!.onended!();
    await advance(CONV.POST_PLAY_MS + 1000);
    expect(h.state()).toBe("listening");
    expect(getSpeech().state).toBe("idle");
    h.c.stop();
  });

  test("a pause while he can talk over the reply: the mic stays open, but nothing records or reads it until go on", async () => {
    fx.settings = [{ key: "speech.cues.set", value: "soft" }]; // talk-over on (the default)
    const h = await speaking();
    expect(recording()).toHaveLength(1);
    pauseSpeech();
    await advance(0);
    expect(openMic()).not.toBeNull();
    expect(recording()).toHaveLength(0);
    fx.level = LOUD; await advance(BARGE.TRIGGER_MS + BARGE.CONFIRM_MS + 1000);
    expect(h.state()).toBe("speaking");
    expect(recording()).toHaveLength(0);
    fx.level = QUIET;
    resumeSpeech();
    await advance(0);
    expect(recording()).toHaveLength(1);
    fx.level = LOUD; await advance(BARGE.TRIGGER_MS + BARGE.CONFIRM_MS + 3 * CONV.TICK_MS);
    expect(fx.sources).toHaveLength(2); // still the resumed sentence
    expect(h.state()).toBe("hearing");
    expect(told).toBe(0);
    fx.level = QUIET; await advance(CONV.END_SILENCE_MS + 200);
    expect(told).toBe(1); // his words
    expect(fx.streams).toHaveLength(1); // asked for once
    h.c.stop();
  });

  test("pause twice, go on: one open mic, also when the next sentence starts", async () => {
    fx.settings = [{ key: "speech.cues.set", value: "soft" }];
    const h = await speaking();
    pauseSpeech();
    expect(pauseSpeech()).toBe(false); // paused already
    resumeSpeech();
    pauseSpeech(); // before the reply is listened over again
    await advance(100);
    expect(openMic()).not.toBeNull();
    expect(recording()).toHaveLength(0);
    fx.level = LOUD; await advance(BARGE.TRIGGER_MS + BARGE.CONFIRM_MS + 1000);
    expect(h.state()).toBe("speaking");
    fx.level = QUIET;
    resumeSpeech();
    expect(resumeSpeech()).toBe(false);
    await advance(100);
    expect(recording()).toHaveLength(1);
    fx.sources.at(-1)!.onended!();
    await advance(100);
    expect(h.state()).toBe("speaking");
    expect(recording()).toHaveLength(1);
    expect(fx.streams).toHaveLength(1); // asked for once
    h.c.stop();
  });

  test("a pause while the clip is still loading, or after the last sentence, holds there", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    await speak();
    deliver(part("c0", 0));
    pauseSpeech();
    await advance(1000);
    expect(fx.sources).toHaveLength(0);
    resumeSpeech();
    await advance(0);
    expect(fx.sources).toHaveLength(1);
    deliver(endOf(1));
    fx.sources[0]!.onended!();
    pauseSpeech();
    await advance(60_000);
    expect(openMic()).toBeNull();
    resumeSpeech();
    await advance(CONV.POST_PLAY_MS + 1000);
    expect(h.state()).toBe("listening");
    h.c.stop();
  });

  test("stop while paused gives him the turn; ending the conversation while paused holds nothing back", async () => {
    const h = await speaking();
    pauseSpeech();
    stopAllSpeech();
    await advance(1000);
    expect(h.state()).toBe("listening");
    expect(told).toBe(1);
    await speak();
    deliver(part("d0", 0, "t2"));
    await advance(0);
    expect(h.state()).toBe("speaking");
    pauseSpeech();
    h.c.stop();
    expect(getSpeech().state).toBe("idle");
    const p = appPlayer();
    p.player.enqueue(part("e0", 0, "t3"));
    await advance(0);
    expect(p.log).toEqual(["e0@0"]);
  });

  test("another voice is paused while the conversation listens: its own new reply waits for go on", async () => {
    const p = appPlayer();
    const h = setup();
    h.c.start();
    await advance(0);
    p.player.enqueue("x0");
    await advance(0);
    pauseSpeech();
    await speak();
    deliver(part("c0", 0));
    await advance(1000);
    expect(fx.sources).toHaveLength(0);
    resumeSpeech();
    await advance(1000);
    expect(fx.sources).toHaveLength(1);
    h.c.stop();
  });
});

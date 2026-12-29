import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BARGE, INTERRUPT_MARK } from "../src/web/lib/conversation.bargein.ts";
import { CONV } from "../src/web/lib/conversation.vad.ts";
import type { VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { onSpeechKey, resetSpeechStop } from "../src/web/lib/voice.stop.ts";
import { resetTrace, voiceTrace } from "../src/web/lib/voice.trace.ts";
import { advance, Ctx, deliver, fx, LOUD, M, openMic, QUIET, setup, speak, useConversationFakes } from "./conversation.harness.ts";

// Talking over a spoken reply (T-877) in the conversation loop, against the fake browser parts (conversation.harness.ts, with a fake
// peer connection for the reply's loopback), with "Interrupt by talking" at its default (on): duck-and-see, the pause, and the
// transcript check that resumes the reply or cuts it and tells the host.

useConversationFakes();

const gains: { value: number }[] = [];
let told = 0;
beforeEach(() => {
  fx.settings = [{ key: "speech.cues.set", value: "soft" }]; // nothing saved for speech.bargeIn: on
  gains.length = 0;
  told = 0;
  resetSpeechStop(async () => { told++; });
  resetTrace();
  Object.assign(Ctx.prototype, { createGain: () => { const gain = { value: 1 }; gains.push(gain); return { gain, connect() {} }; } });
  Object.defineProperty(Ctx.prototype, "currentTime", { configurable: true, get: () => fx.now / 1000 });
});
afterEach(() => { for (const k of ["createGain", "currentTime"]) delete (Ctx.prototype as unknown as Record<string, unknown>)[k]; });

const part = (id: string, seq: number, text = "the build passed and the release is ready"): VoiceEvent =>
  ({ type: "voice", id, text, at: 1, managerId: M, turn: "t1", seq });

/** A conversation whose first turn was sent and whose reply's first clip now plays (from `startedAt`). */
async function speaking() {
  const h = setup();
  h.c.start();
  await advance(0);
  await speak();
  expect(h.sent).toEqual(["hello there"]);
  deliver(part("c0", 0));
  deliver(part("c1", 1));
  await advance(0);
  expect(h.state()).toBe("speaking");
  expect(fx.sources[0]!.started).toBe(true);
  return { ...h, startedAt: fx.now };
}

/** Holds his voice over the reply until it pauses; the time it paused. */
async function talkOver(h: { state: () => string }): Promise<number> {
  fx.level = LOUD;
  for (let i = 0; i < 40 && h.state() === "speaking"; i++) await advance(CONV.TICK_MS);
  expect(h.state()).toBe("hearing");
  return fx.now;
}
/** He stops talking: the turn ends and its words are checked. */
const stopTalking = async () => { fx.level = QUIET; await advance(CONV.END_SILENCE_MS + 200); };

describe("talking over a reply", () => {
  test("the reply plays through the loopback and the mic stays open; the open is logged with the mic's settings", async () => {
    const h = await speaking();
    expect(openMic()).not.toBeNull();
    expect(fx.peers).toHaveLength(2);
    const open = voiceTrace().infos.find((i) => i.event === "open");
    expect(open?.data.out).toBe("loopback");
    expect(open?.data).toHaveProperty("ec");
    h.c.stop();
    expect(fx.peers.every((p) => p.closed)).toBe(true);
  });

  test("echo that drops with the duck is not confirmed: the volume comes back and the reply goes on", async () => {
    const h = await speaking();
    fx.level = () => LOUD * (gains[0]?.value ?? 1); // our own reply as the mic hears it: it follows the reply's volume
    await advance(BARGE.TRIGGER_MS + CONV.TICK_MS);
    expect(gains[0]!.value).toBe(BARGE.DUCK);
    await advance(BARGE.GIVE_UP_MS);
    expect(gains[0]!.value).toBe(1);
    expect(fx.sources[0]!.stopped).toBe(false);
    expect(h.state()).toBe("speaking");
    expect(told).toBe(0);
  });

  test("a voice held through the duck cuts the reply and listens at once, before any transcript; the host is told", async () => {
    const h = await speaking();
    let release = () => {};
    fx.transcribeGate = new Promise<void>((res) => { release = res; }); // the speech service has not answered (nor been asked)
    fx.level = LOUD;
    await advance(BARGE.TRIGGER_MS + CONV.TICK_MS);
    expect(gains[0]!.value).toBe(BARGE.DUCK);
    expect(fx.sources[0]!.stopped).toBe(false);
    await talkOver(h);
    expect(fx.sources[0]!.stopped).toBe(true);
    expect(told).toBe(1); // cut for good now, not paused until his words are written down
    expect(h.state()).toBe("hearing");
    expect(openMic()).not.toBeNull(); // the same mic goes on recording: his first words are kept
    const decision = voiceTrace().infos.find((i) => i.event === "decision");
    expect(decision?.data).toMatchObject({ decision: "cut", reason: "sustained speech through the duck" });
    expect(decision?.data.speechMs).toBeGreaterThanOrEqual(BARGE.CONFIRM_MS);
    release();
  });

  test("a brief sound over the reply ducks it, then the volume comes back and the reply plays on", async () => {
    const h = await speaking();
    fx.level = LOUD;
    await advance(BARGE.TRIGGER_MS + 2 * CONV.TICK_MS); // a cough: just long enough to duck
    expect(gains[0]!.value).toBe(BARGE.DUCK);
    fx.level = QUIET;
    await advance(BARGE.GIVE_UP_MS);
    expect(gains[0]!.value).toBe(1);
    expect(h.state()).toBe("speaking");
    expect(fx.sources[0]!.stopped).toBe(false);
    expect(told).toBe(0);
    expect(voiceTrace().infos.find((i) => i.event === "decision")?.data).toMatchObject({ decision: "restore", reason: "brief: too little speech after the duck" });
  });

  test("an echo transcript after a cut is dropped: nothing is sent, the reply does not come back, the loop listens", async () => {
    const h = await speaking();
    fx.transcript = "the release is ready";
    await talkOver(h);
    await stopTalking();
    expect(h.sent).toEqual(["hello there"]);
    expect(told).toBe(1);
    expect(h.state()).toBe("listening");
    expect(fx.sources).toHaveLength(1);
  });

  test("the echo is known also with a long report waiting behind the clip that plays (T-2345)", async () => {
    const h = await speaking();
    for (let i = 2; i < 100; i++) deliver(part(`c${i}`, i, `other words of piece ${i}`));
    fx.transcript = "the release is ready"; // the words of the first clip, 100 clips ago
    await talkOver(h);
    await stopTalking();
    expect(h.sent).toEqual(["hello there"]);
  });

  test("an empty transcript after a cut does not resume the reply: the loop keeps listening and his next words are marked", async () => {
    const h = await speaking();
    fx.transcript = "";
    await talkOver(h);
    await stopTalking();
    expect(h.sent).toEqual(["hello there"]);
    expect(h.state()).toBe("listening");
    expect(fx.sources).toHaveLength(1);
    expect(openMic()).not.toBeNull();
    fx.transcript = "tunggu";
    await speak();
    expect(h.sent.at(-1)).toBe(`tunggu\n\n${INTERRUPT_MARK}`);
  });

  test("his own words after the cut are sent marked; the host was told once; the rest never plays", async () => {
    const h = await speaking();
    await talkOver(h);
    expect(told).toBe(1);
    await stopTalking();
    expect(told).toBe(1);
    expect(h.sent).toEqual(["hello there", `hello there\n\n${INTERRUPT_MARK}`]);
    expect(fx.sources).toHaveLength(1);
    expect(voiceTrace().infos.find((i) => i.event === "reply")?.data.step).toBe("cut");
  });

  test("late clips of the cut reply are dropped; the next reply plays", async () => {
    const h = await speaking();
    await talkOver(h);
    expect(deliver(part("c2", 2))).toBe(true);
    await stopTalking();
    expect(fx.sources).toHaveLength(1);
    deliver({ type: "voice", id: "n0", text: "ok, stopping", at: 2, managerId: M, turn: "t2", seq: 0 });
    await advance(0);
    expect(h.state()).toBe("speaking");
    expect(fx.sources).toHaveLength(2);
  });

  test("Space while he talks after a cut changes nothing: the reply is already stopped and his turn goes on", async () => {
    const h = await speaking();
    await talkOver(h);
    const e = { key: " ", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, target: null,
      preventDefault() {}, stopPropagation() {} } as unknown as KeyboardEvent;
    onSpeechKey(e);
    expect(told).toBe(1);
    expect(h.state()).toBe("hearing");
    await stopTalking();
    expect(fx.sources).toHaveLength(1);
  });

  test("a manual interrupt stops the reply and listens; the next message is marked", async () => {
    const h = await speaking();
    expect(h.c.interrupt()).toBe(true);
    expect(fx.sources[0]!.stopped).toBe(true);
    expect(told).toBe(1);
    await advance(0);
    expect(h.state()).toBe("listening");
    expect(openMic()).not.toBeNull();
    expect(h.c.interrupt()).toBe(false); // nothing plays now
    await speak();
    expect(h.sent.at(-1)).toBe(`hello there\n\n${INTERRUPT_MARK}`);
  });

  test("switched off, the mic is closed while the reply plays and no loopback opens", async () => {
    fx.settings = [{ key: "speech.cues.set", value: "soft" }, { key: "speech.bargeIn", value: false }];
    const h = await speaking();
    expect(openMic()).toBeNull();
    expect(fx.peers).toHaveLength(0);
    fx.level = LOUD;
    await advance(2000);
    expect(fx.sources[0]!.stopped).toBe(false);
    expect(h.state()).toBe("speaking");
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BARGE, INTERRUPT_MARK } from "../src/web/lib/conversation.bargein.ts";
import { CONV } from "../src/web/lib/conversation.vad.ts";
import type { VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { advance, Ctx, deliver, fx, LOUD, M, openMic, QUIET, setup, speak, useConversationFakes } from "./conversation.harness.ts";

// Talking over a spoken reply (T-877) in the conversation loop, against the fake browser parts (conversation.harness.ts), with
// "Interrupt by talking" at its default (on).

useConversationFakes();

const gains: { value: number }[] = [];
beforeEach(() => {
  fx.settings = [{ key: "speech.cues.set", value: "soft" }]; // nothing saved for speech.bargeIn: on
  gains.length = 0;
  Object.assign(Ctx.prototype, { createGain: () => { const gain = { value: 1 }; gains.push(gain); return { gain, connect() {} }; } });
});
afterEach(() => { delete (Ctx.prototype as unknown as Record<string, unknown>).createGain; });

const part = (id: string, seq: number, text = "the build passed and the release is ready"): VoiceEvent =>
  ({ type: "voice", id, text, at: 1, managerId: M, turn: "t1", seq });

/** A conversation whose first turn was sent and whose reply's first clip now plays. */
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
  return h;
}

describe("talking over a reply", () => {
  test("the mic stays open while the reply plays", async () => {
    await speaking();
    expect(openMic()).not.toBeNull();
  });

  test("speech ducks the reply, more speech cuts it, and his words are sent marked as an interruption", async () => {
    const h = await speaking();
    fx.level = LOUD;
    await advance(BARGE.TRIGGER_MS + CONV.TICK_MS);
    expect(gains[0]!.value).toBe(BARGE.DUCK);
    expect(fx.sources[0]!.stopped).toBe(false);
    await advance(BARGE.CONFIRM_MS + CONV.TICK_MS);
    expect(fx.sources[0]!.stopped).toBe(true);
    expect(h.state()).toBe("hearing");
    const mic = openMic();
    expect(mic).not.toBeNull(); // the same mic goes on recording: his first words are kept
    fx.level = QUIET;
    await advance(CONV.END_SILENCE_MS + 200);
    expect(h.sent).toEqual(["hello there", `hello there\n\n${INTERRUPT_MARK}`]);
    expect(fx.sources).toHaveLength(1); // the rest of the cut reply never played
  });

  test("late clips of the cut reply are dropped; the next reply plays", async () => {
    const h = await speaking();
    fx.level = LOUD;
    await advance(BARGE.TRIGGER_MS + BARGE.CONFIRM_MS + 3 * CONV.TICK_MS);
    expect(h.state()).toBe("hearing");
    expect(deliver(part("c2", 2))).toBe(true);
    fx.level = QUIET;
    await advance(CONV.END_SILENCE_MS + 200);
    expect(fx.sources).toHaveLength(1);
    deliver({ type: "voice", id: "n0", text: "ok, stopping", at: 2, managerId: M, turn: "t2", seq: 0 });
    await advance(0);
    expect(h.state()).toBe("speaking");
    expect(fx.sources).toHaveLength(2);
  });

  test("a transcript that is the reply's own words is echo: nothing is sent, it listens again", async () => {
    const h = await speaking();
    fx.transcript = "the release is ready";
    fx.level = LOUD;
    await advance(BARGE.TRIGGER_MS + BARGE.CONFIRM_MS + 3 * CONV.TICK_MS);
    fx.level = QUIET;
    await advance(CONV.END_SILENCE_MS + 200);
    expect(h.sent).toEqual(["hello there"]);
    expect(h.state()).toBe("listening");
  });

  test("speech that is not confirmed restores the volume and the reply goes on", async () => {
    const h = await speaking();
    fx.level = LOUD;
    await advance(BARGE.TRIGGER_MS + CONV.TICK_MS);
    expect(gains[0]!.value).toBe(BARGE.DUCK);
    fx.level = QUIET;
    await advance(BARGE.GIVE_UP_MS);
    expect(gains[0]!.value).toBe(1);
    expect(fx.sources[0]!.stopped).toBe(false);
    expect(h.state()).toBe("speaking");
  });

  test("a manual interrupt stops the reply and listens; the next message is marked", async () => {
    const h = await speaking();
    expect(h.c.interrupt()).toBe(true);
    expect(fx.sources[0]!.stopped).toBe(true);
    await advance(0);
    expect(h.state()).toBe("listening");
    expect(openMic()).not.toBeNull();
    expect(h.c.interrupt()).toBe(false); // nothing plays now
    await speak();
    expect(h.sent.at(-1)).toBe(`hello there\n\n${INTERRUPT_MARK}`);
  });

  test("switched off, the mic is closed while the reply plays", async () => {
    fx.settings = [{ key: "speech.cues.set", value: "soft" }, { key: "speech.bargeIn", value: false }];
    const h = await speaking();
    expect(openMic()).toBeNull();
    fx.level = LOUD;
    await advance(2000);
    expect(fx.sources[0]!.stopped).toBe(false);
    expect(h.state()).toBe("speaking");
  });
});

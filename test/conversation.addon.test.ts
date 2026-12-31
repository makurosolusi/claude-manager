import { describe, expect, test } from "bun:test";
import { CONV, CONV_SAY, countdownOf } from "../src/web/lib/conversation.vad.ts";
import { CUE } from "../src/web/lib/conversation.cue.ts";
import { pauseLabel, sendsNow } from "../src/web/components/conversation.button.tsx";
import { advance, allReleased, clip, deliver, fx, LOUD, M, openMic, QUIET, recording, recordTones, setup, speak, useConversationFakes } from "./conversation.harness.ts";

// T-819: the owner's turn ends after a 3 s pause that counts down on screen (or at once on click/Enter), and the mic stays open while
// the manager works so more words go as another message, until the reply starts playing.

useConversationFakes();
const transcribed = () => fx.fetched.filter((u) => u === "/api/speech/transcribe").length;

describe("the pause before sending", () => {
  test("a 2 s pause and then more speech stays one turn: one clip, one message", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    fx.level = LOUD; await advance(1000);
    fx.level = QUIET; await advance(1900); // a 2 s pause (measured from the last loud frame, one tick earlier)
    expect(h.state()).toBe("hearing");
    expect(h.pauses).toEqual([3, 2]); // counting down
    fx.level = LOUD; await advance(1000);
    expect(h.pauses.at(-1)).toBeNull(); // more speech cancels the countdown
    expect([fx.recs.length, fx.streams.length]).toEqual([1, 1]); // still the same recording
    fx.level = QUIET; await advance(CONV.END_SILENCE_MS + 200);
    expect(transcribed()).toBe(1);
    expect(h.sent).toEqual(["hello there"]);
  });

  test("3 s of silence sends the turn after counting down 3, 2, 1", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    fx.level = LOUD; await advance(1000);
    fx.level = QUIET; await advance(CONV.END_SILENCE_MS - 200);
    expect(h.sent).toEqual([]);
    expect(h.pauses).toEqual([3, 2, 1]);
    await advance(400);
    expect(h.sent).toEqual(["hello there"]);
    expect(h.pauses).toEqual([3, 2, 1, null]);
  });

  test("send now (the chip's click or Enter) sends during the countdown, and does nothing before speech", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    h.c.sendNow(); // nothing said yet
    await advance(0);
    expect(h.state()).toBe("listening");
    fx.level = LOUD; await advance(1000);
    fx.level = QUIET; await advance(CONV.COUNTDOWN_AFTER_MS + 100);
    expect(h.pauses).toEqual([3]);
    h.c.sendNow();
    await advance(0);
    expect(h.sent).toEqual(["hello there"]);
    expect(h.pauses.at(-1)).toBeNull();
  });

  test("countdown seconds, the chip's words, and which key sends now", () => {
    expect([countdownOf(null), countdownOf(CONV.COUNTDOWN_AFTER_MS - 1)]).toEqual([null, null]);
    expect([countdownOf(CONV.COUNTDOWN_AFTER_MS), countdownOf(1000), countdownOf(2000), countdownOf(2999), countdownOf(5000)]).toEqual([3, 2, 1, 1, 1]);
    expect(pauseLabel(2)).toBe("Sending in 2…");
    const key = { key: "Enter", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false };
    expect(sendsNow(key, 2)).toBe(true);
    expect(sendsNow(key, null)).toBe(false); // no countdown: Enter is the composer's
    expect(sendsNow({ ...key, shiftKey: true }, 2)).toBe(false);
    expect(sendsNow({ ...key, isComposing: true }, 2)).toBe(false);
    expect(sendsNow({ ...key, key: "a" }, 2)).toBe(false);
  });
});

describe("adding more while the manager works", () => {
  test("speech while the manager works is sent as another message, without a ting, and listening continues", async () => {
    const tones = recordTones();
    try {
      const h = setup(true);
      h.c.start();
      await advance(CUE.waitMs);
      await speak();
      expect(h.state()).toBe("adding");
      expect(openMic()).not.toBeNull();
      const ting = tones.hz.filter((hz) => hz === CUE.hz).length;
      expect(ting).toBe(1); // the start only
      fx.transcript = "and one more thing";
      await speak();
      expect(h.sent).toEqual(["hello there", "and one more thing"]);
      expect(h.state()).toBe("adding");
      expect(openMic()).not.toBeNull();
      expect(tones.hz.filter((hz) => hz === CUE.hz).length).toBe(ting);
      await advance(CONV.IDLE_END_MS + 10_000); // a long job: the quiet owner is waiting, not gone
      expect(h.state()).toBe("adding");
      expect(h.notes).not.toContain(CONV_SAY.quiet);
      h.c.stop(null);
    } finally {
      tones.restore();
    }
  });

  test("the reply audio starting closes the mic; after it played: the ting, then listening", async () => {
    const tones = recordTones();
    try {
      const h = setup(() => false);
      h.c.start();
      await advance(CUE.waitMs);
      await speak();
      expect(openMic()).not.toBeNull();
      deliver(clip("c1", M));
      await advance(0);
      expect(h.state()).toBe("speaking");
      expect(allReleased()).toBe(true);
      const before = tones.hz.filter((hz) => hz === CUE.hz).length;
      const opened = fx.streams.length;
      fx.sources[0]!.onended!();
      await advance(CONV.POST_PLAY_MS);
      expect(tones.hz.filter((hz) => hz === CUE.hz).length).toBe(before + 1);
      expect(fx.streams).toHaveLength(opened); // the ting first
      await advance(CUE.waitMs);
      expect(h.state()).toBe("listening");
      expect(openMic()).toBe(fx.streams.at(-1)!);
      h.c.stop(null);
    } finally {
      tones.restore();
    }
  });

  test("a reply arriving while the owner adds more waits until the addition is sent", async () => {
    const h = setup(true);
    h.c.start();
    await advance(0);
    await speak();
    fx.level = LOUD; await advance(1000);
    expect(h.state()).toBe("hearing");
    deliver(clip("c1", M));
    await advance(0);
    expect(fx.sources).toHaveLength(0);
    fx.level = QUIET; await advance(CONV.END_SILENCE_MS + 200);
    expect(h.sent).toHaveLength(2);
    expect(h.state()).toBe("speaking");
    expect(allReleased()).toBe(true);
  });

  test("no reply after the manager's turn: the note, a new recording for the owner's turn", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    await speak();
    expect(h.state()).toBe("adding");
    const adding = recording()[0]!;
    await advance(CONV.REPLY_START_MS + CONV.REPLY_WAIT_MS + 100);
    expect(h.notes).toContain(CONV_SAY.noReply);
    expect(h.state()).toBe("listening");
    expect(adding.state).toBe("inactive");
    expect(recording()).toHaveLength(1);
    expect(openMic()).toBe(fx.streams[0]!); // the same mic
    h.c.stop(null);
  });
});

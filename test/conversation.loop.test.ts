import { describe, expect, test } from "bun:test";
import { createConversation } from "../src/web/lib/conversation.loop.ts";
import { CONV, CONV_SAY, type ConvState } from "../src/web/lib/conversation.vad.ts";
import { MIC_SAY } from "../src/web/lib/mic.record.ts";
import type { VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { SEQ_WAIT_MS } from "../src/web/lib/voice.queue.ts";
import { LIVE_FALLBACK } from "../src/web/lib/live.fallback.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { CUE, SENT_CUE, SOUND_GONE } from "../src/web/lib/conversation.cue.ts";
import { advance, allReleased, clip, deliver, fx, LOUD, M, openMic, QUIET, recordTones, setup, speak, useConversationFakes } from "./conversation.harness.ts";

// The conversation loop's state machine against fake browser parts (conversation.harness.ts).

useConversationFakes();

describe("conversation loop", () => {
  test("a full turn: listening, hearing, sending, adding while the manager works, speaking, listening again", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    expect(h.states.slice(0, 2)).toEqual(["starting", "listening"]);
    expect(fx.streams).toHaveLength(1);
    await speak();
    expect(h.states).toContain("hearing");
    // Writing the clip down is its own state, before the words are sent (T-877).
    expect(h.states.indexOf("transcribing")).toBeGreaterThan(h.states.indexOf("hearing"));
    expect(h.states.indexOf("sending")).toBeGreaterThan(h.states.indexOf("transcribing"));
    expect(h.sent).toEqual(["hello there"]);
    expect(h.state()).toBe("adding");
    expect(fx.recs.map((r) => r.state)).toEqual(["inactive", "recording"]); // the sent turn's recording ended; a new one listens for more
    expect(openMic()).toBe(fx.streams[0]!); // on the same mic
    expect(deliver(clip("c1", M))).toBe(true);
    await advance(0);
    expect(h.state()).toBe("speaking");
    expect(allReleased()).toBe(true); // the mic is closed while the reply plays, as talking over it is off
    expect(fx.sources).toHaveLength(1);
    expect(fx.sources[0]!.started).toBe(true);
    fx.sources[0]!.onended!();
    await advance(CONV.POST_PLAY_MS);
    expect(h.state()).toBe("listening");
    expect(fx.streams).toHaveLength(2);
    h.c.stop(CONV_SAY.stopped);
    expect(h.state()).toBe("off");
    expect(allReleased()).toBe(true);
    expect(fx.contexts[0]!.closed).toBe(true);
    await advance(0); // a write goes out a tick later: it first waits for current data
    expect(fx.puts).toEqual([{ scope: "web", managerId: M, on: true }, { scope: "web", managerId: M, on: false }]); // on for the talk, off again after
    expect(h.notes.at(-1)).toBe(CONV_SAY.stopped);
  });

  describe("spoken replies (T-825)", () => {
    test("off at the start: turned on before the first listen, and off again at the end", async () => {
      let open!: () => void;
      fx.putGate = new Promise<void>((r) => { open = r; });
      const h = setup();
      h.c.start();
      await advance(0);
      expect(fx.puts).toEqual([{ scope: "web", managerId: M, on: true }]);
      expect(h.state()).toBe("starting");
      expect(fx.streams).toHaveLength(0); // no mic until replies are on
      open();
      await advance(0);
      expect(h.state()).toBe("listening");
      fx.putGate = null;
      h.c.stop(CONV_SAY.stopped);
      await advance(0);
      expect(fx.puts.at(-1)).toEqual({ scope: "web", managerId: M, on: false });
    });

    test("already on: no switch at the start, and still on at the end", async () => {
      fx.repliesOn = true;
      const h = setup();
      h.c.start();
      await advance(0);
      expect(h.state()).toBe("listening");
      h.c.stop(CONV_SAY.stopped);
      await advance(0);
      expect(fx.puts).toEqual([]);
    });

    test("turning on fails: a plain note, and the conversation goes on in text", async () => {
      fx.putFail = true;
      const h = setup();
      h.c.start();
      await advance(0);
      expect(h.notes.some((n) => n?.startsWith("Spoken replies could not be turned on: ") && n.includes("refused"))).toBe(true);
      expect(h.state()).toBe("listening");
      await speak();
      expect(h.sent).toEqual(["hello there"]);
      h.c.stop(CONV_SAY.stopped);
    });

    test("stopped while turning on: the mic never opens and replies end off", async () => {
      let open!: () => void;
      fx.putGate = new Promise<void>((r) => { open = r; });
      const h = setup();
      h.c.start();
      await advance(0);
      h.c.stop(CONV_SAY.stopped);
      open();
      await advance(0);
      expect(fx.streams).toHaveLength(0);
      expect(fx.puts.at(-1)).toEqual({ scope: "web", managerId: M, on: false });
    });
  });

  const drive: Record<string, () => Promise<void>> = {
    listening: async () => {},
    hearing: async () => { fx.level = LOUD; await advance(500); },
    transcribing: async () => { fx.transcribeGate = new Promise(() => {}); await speak(); },
    adding: async () => { await speak(); },
    speaking: async () => { await speak(); deliver(clip("c1", M)); await advance(0); },
  };
  for (const [want, go] of Object.entries(drive)) {
    test(`stop while ${want} releases the mic and the audio, and nothing runs after`, async () => {
      const h = setup();
      h.c.start();
      await advance(0);
      await go();
      expect(h.state()).toBe(want as ConvState);
      const opened = fx.streams.length;
      h.c.stop(CONV_SAY.stopped);
      expect(h.state()).toBe("off");
      expect(allReleased()).toBe(true);
      expect(fx.sources.every((s) => !s.started || s.stopped)).toBe(true);
      expect(fx.contexts[0]!.closed).toBe(true);
      fx.level = LOUD;
      await advance(CONV.REPLY_WAIT_MS + CONV.REPLY_START_MS);
      expect(h.state()).toBe("off");
      expect(fx.streams).toHaveLength(opened);
    });
  }

  test("a reply that never reports its end counts as played after its length plus the grace", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    await speak();
    deliver(clip("c1", M));
    await advance(0);
    expect(h.state()).toBe("speaking");
    await advance(1000 + CONV.PLAY_GRACE_MS - 100);
    expect(h.state()).toBe("speaking");
    await advance(100 + CONV.POST_PLAY_MS);
    expect(h.state()).toBe("listening");
    expect(fx.sources[0]!.stopped).toBe(true);
  });

  test("playback waits for the audio to resume, and the watchdog still frees a held context", async () => {
    fx.resumeHangs = true;
    const h = setup();
    h.c.start();
    await advance(0);
    await speak();
    deliver(clip("c1", M));
    await advance(0);
    expect(h.state()).toBe("speaking");
    expect(fx.sources).toHaveLength(0); // not started before resume()
    await advance(1000 + CONV.PLAY_GRACE_MS + CONV.POST_PLAY_MS);
    expect(h.state()).toBe("listening");
  });

  test("a slow speech service says so and listens again, however often; other failures still end after two (T-877)", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    fx.transcribeFail = { error: CONV_SAY.slow, code: "failed" };
    for (let i = 0; i < 3; i++) {
      await speak();
      expect(h.state()).toBe("listening");
      expect(h.notes.at(-1)).toBe(CONV_SAY.slow);
    }
    expect(h.sent).toEqual([]);
    fx.transcribeFail = { error: "Listening failed.", code: "failed" };
    await speak();
    expect(h.state()).toBe("listening");
    await speak();
    expect(h.state()).toBe("off");
    expect(h.notes.at(-1)).toBe(CONV_SAY.errors);
  });

  test("a stale session: stop and start during transcription, the old words are not sent", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    let open!: () => void;
    fx.transcribeGate = new Promise((r) => { open = r; });
    await speak();
    expect(h.state()).toBe("transcribing");
    h.c.stop(CONV_SAY.stopped);
    fx.transcribeGate = null;
    h.c.start();
    await advance(0);
    expect(h.state()).toBe("listening");
    const fresh = fx.streams.at(-1)!;
    open();
    await advance(0);
    expect(h.sent).toEqual([]);
    expect(h.state()).toBe("listening");
    expect(fresh.tracks[0]!.stopped).toBe(false);
  });

  test("an unnamed clip is a reply only from a host that names none", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    await speak();
    expect(deliver(clip("old-1"))).toBe(true); // older host: whatever plays while it waits is the reply
    await advance(0);
    fx.sources[0]!.onended!();
    await advance(CONV.POST_PLAY_MS);
    await speak();
    expect(deliver(clip("c2", M))).toBe(true);
    expect(deliver(clip("notice-1"))).toBe(false); // this host names its clips: an unnamed one is a notice
    expect(deliver(clip("c3", "other"))).toBe(false);
  });

  describe("a streamed reply", () => {
    const part = (id: string, seq: number, turn = "t1"): VoiceEvent => ({ type: "voice", id, text: "one sentence.", at: 1, managerId: M, turn, seq });
    const endOf = (seq: number, turn = "t1"): VoiceEvent => ({ type: "voice", id: `end-${turn}`, text: "", at: 1, managerId: M, turn, seq, end: true });
    const fetchedClips = () => fx.fetched.filter((u) => u.startsWith("/api/voice/clip/")).map((u) => u.slice("/api/voice/clip/".length));

    test("plays its clips in seq order, fetching the next while one plays, and listens once the end came and the last clip ended", async () => {
      const h = setup(true); // the manager still works: only the end frame ends its turn
      h.c.start();
      await advance(0);
      await speak();
      expect(deliver(part("c1", 1))).toBe(true);
      expect(deliver(part("c0", 0))).toBe(true);
      await advance(0);
      expect(h.state()).toBe("speaking");
      expect(fetchedClips()).toEqual(["c0", "c1"]); // c1 fetched while c0 plays
      fx.sources[0]!.onended!();
      await advance(0);
      expect(fx.sources).toHaveLength(2);
      expect(deliver(endOf(2))).toBe(true);
      await advance(CONV.POST_PLAY_MS);
      expect(h.state()).toBe("speaking"); // the last clip still plays
      fx.sources[1]!.onended!();
      await advance(CONV.POST_PLAY_MS);
      expect(h.state()).toBe("listening");
      expect(h.notes).not.toContain(CONV_SAY.noReply);
      expect(fetchedClips()).not.toContain("end-t1");
    });

    test("an end frame while waiting goes straight to listening, without the no-reply wait", async () => {
      const h = setup(true);
      h.c.start();
      await advance(0);
      await speak();
      deliver(part("c0", 0));
      await advance(0);
      fx.sources[0]!.onended!();
      await advance(CONV.POST_PLAY_MS);
      expect(h.state()).toBe("adding"); // working, end not yet seen ("thinking", with the mic closed, until T-2345)
      deliver(endOf(1));
      await advance(CONV.POST_PLAY_MS);
      expect(h.state()).toBe("listening");
      expect(h.notes).not.toContain(CONV_SAY.noReply);
    });

    test("after a message in the middle of the work the mic is open: he can add to it, and the next message is read all the same (T-2345)", async () => {
      const h = setup(true);
      h.c.start();
      await advance(0);
      await speak();
      deliver(part("c0", 0));
      await advance(0);
      fx.sources[0]!.onended!();
      await advance(CONV.POST_PLAY_MS);
      expect(openMic()).not.toBeNull();
      deliver(part("c1", 1));
      await advance(0);
      expect(h.state()).toBe("speaking");
      fx.sources[1]!.onended!();
      await advance(CONV.POST_PLAY_MS);
      await speak();
      expect(h.sent).toEqual(["hello there", "hello there"]);
      h.c.stop(CONV_SAY.stopped);
      expect(allReleased()).toBe(true);
    });

    test("a message that came while he talks is dropped by the stop his own words cause, and never plays (T-2345)", async () => {
      const h = setup(true);
      h.c.start();
      await advance(0);
      await speak();
      fx.level = LOUD;
      await advance(1000);
      expect(h.state()).toBe("hearing");
      expect(deliver(part("c0", 0))).toBe(true);
      deliver({ type: "voice", id: "stop", text: "", at: 1, end: true, stop: true }); // the host's answer to his message
      fx.level = QUIET;
      await advance(CONV.REPLY_WAIT_MS);
      expect(h.sent).toHaveLength(2);
      expect(fx.sources).toHaveLength(0);
      h.c.stop(CONV_SAY.stopped);
    });

    test("a missing chunk is skipped after a short wait", async () => {
      const h = setup(true);
      h.c.start();
      await advance(0);
      await speak();
      deliver(part("c0", 0));
      deliver(part("c2", 2));
      await advance(0);
      fx.sources[0]!.onended!();
      await advance(SEQ_WAIT_MS - 100);
      expect(fx.sources).toHaveLength(1);
      await advance(100);
      expect(fx.sources).toHaveLength(2);
      expect(fetchedClips()).toEqual(["c0", "c2"]);
    });

    test("a newer turn drops the older one's queue, and the old turn's end does not end the new reply", async () => {
      const h = setup(true);
      h.c.start();
      await advance(0);
      await speak();
      deliver(part("a0", 0, "old"));
      await advance(0);
      deliver(part("a1", 1, "old")); // prefetched behind a0
      deliver(part("a2", 2, "old"));
      deliver(part("b0", 0, "new"));
      expect(deliver(endOf(3, "old"))).toBe(true);
      expect(fx.sources[0]!.stopped).toBe(false); // the sentence playing now is not cut mid-word
      fx.sources[0]!.onended!();
      await advance(0);
      expect(fx.sources).toHaveLength(2); // a1 was fetched ahead, but the newer turn plays instead (T-841)
      fx.sources[1]!.onended!();
      await advance(0);
      expect(fetchedClips()).toEqual(["a0", "a1", "b0"]);
      expect(deliver(part("a3", 3, "old"))).toBe(true); // a late clip of the cut turn: taken and dropped
      await advance(CONV.POST_PLAY_MS);
      expect(fx.sources).toHaveLength(2);
      expect(h.state()).toBe("adding"); // the new turn has not ended: the old turn's end did not make it his turn
      deliver(endOf(1, "new"));
      await advance(CONV.POST_PLAY_MS);
      expect(h.state()).toBe("listening");
    });
  });

  test("the mic track ending (unplugged, taken by the system) ends the conversation", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    fx.streams[0]!.tracks[0]!.onended!();
    expect(h.state()).toBe("off");
    expect(h.notes.at(-1)).toBe(MIC_SAY.failed);
  });

  test("voice replies that could not be read count as off: turned on, and off at the end", async () => {
    fx.repliesFail = true;
    const h = setup();
    h.c.start();
    await advance(0);
    expect(h.state()).toBe("listening");
    h.c.stop(CONV_SAY.stopped);
    await advance(0);
    expect(fx.puts).toEqual([{ scope: "web", managerId: M, on: true }, { scope: "web", managerId: M, on: false }]);
  });

  test("no live line here: previews from the host only while the owner speaks, and the final text replaces them (T-811)", async () => {
    resetLiveOptions();
    fx.liveHere = "ready";
    const live: string[] = [];
    const sent: string[] = [];
    const c = createConversation({ managerId: M, send: async (t) => { sent.push(t); return true; }, working: () => false, onState: () => {}, onNote: () => {}, onLive: (t) => live.push(t) });
    const transcribed = () => fx.fetched.filter((u) => u === "/api/speech/transcribe").length;
    const chunk = async () => { fx.recs.at(-1)!.ondataavailable?.({ data: new Blob(["v"]) }); await advance(1000); };
    c.start();
    await advance(0);
    for (let i = 0; i < 5; i++) await chunk();
    expect(transcribed()).toBe(0); // the quiet before speech is never sent
    fx.transcript = "hel";
    fx.level = LOUD;
    await advance(CONV.SPEECH_START_MS + LIVE_FALLBACK.firstMs - 200);
    expect(transcribed()).toBe(0);
    await chunk();
    expect(transcribed()).toBe(1);
    expect(live.at(-1)).toBe("hel");
    for (let i = 0; i < 3; i++) await chunk();
    expect(transcribed()).toBe(2); // then one every everyMs
    fx.transcript = "hello there";
    fx.level = QUIET;
    await advance(CONV.END_SILENCE_MS + 200);
    expect(sent).toEqual(["hello there"]);
    expect(live.at(-1)).toBe("");
    const after = transcribed();
    await advance(10_000);
    expect(transcribed()).toBe(after); // the turn is over: no more previews (the mic listening for more is quiet)
    c.stop(null);
  });

  test("a turn tone plays on the conversation's context before his turn is recorded, at the start and after a reply", async () => {
    const tones = recordTones();
    try {
      const h = setup();
      h.c.start();
      await advance(0);
      expect([h.state(), tones.at.length, fx.streams.length]).toEqual(["listening", 1, 0]); // the tone first, the mic still closed
      await advance(CUE.waitMs);
      expect(fx.streams).toHaveLength(1);
      await advance(SOUND_GONE.ROOM_MS); // the tone has left the room
      fx.level = LOUD; await advance(CONV.SPEECH_START_MS + 50); // a short noise: too little speech, the turn is retried
      fx.level = QUIET; await advance(CONV.END_SILENCE_MS + 100);
      expect([h.state(), tones.at.length, fx.recs.length]).toEqual(["listening", 1, 2]); // the retry records again without a tone
      await speak();
      expect([h.state(), tones.at.length, fx.recs.length]).toEqual(["adding", 3, 3]); // the sent tone, then listening for more without a ting
      deliver(clip("c1", M));
      await advance(0);
      fx.sources[0]!.onended!();
      await advance(CONV.POST_PLAY_MS);
      // one sent tone (two notes) for the real turn, none for the dropped clip, and a different pitch from the turn tone
      expect(tones.hz.slice(1, 3)).toEqual([...SENT_CUE.hz]);
      expect(SENT_CUE.hz).not.toContain(CUE.hz);
      expect([tones.at.length, fx.recs.length]).toEqual([4, 3]);
      await advance(CUE.waitMs);
      expect(fx.recs).toHaveLength(4);
      h.c.stop(null);
    } finally {
      tones.restore();
    }
  });
});

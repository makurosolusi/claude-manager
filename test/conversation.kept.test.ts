import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { BARGE } from "../src/web/lib/conversation.bargein.ts";
import { CUE, goneMs, SOUND_GONE } from "../src/web/lib/conversation.cue.ts";
import { createKept } from "../src/web/lib/conversation.kept.ts";
import { TURN_SOUND } from "../src/web/lib/conversation.mic.ts";
import { createConversation, SEND_FAILED } from "../src/web/lib/conversation.loop.ts";
import { CONV, createVad, type ConvState } from "../src/web/lib/conversation.vad.ts";
import * as micRecord from "../src/web/lib/mic.record.ts";
import type { VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { pauseSpeech, resumeSpeech } from "../src/web/lib/voice.stop.ts";
import { advance, allReleased, Ctx, deliver, devicesChange, fx, LOUD, M, openMic, QUIET, recording, recordTones, setup, speak, useConversationFakes } from "./conversation.harness.ts";

// T-2593: one microphone from the start of a conversation to its end. The stand-in grants a new stream for each call, so asking twice shows.

useConversationFakes();

const TALK_OVER = [{ key: "speech.cues.set", value: "soft" }]; // "Interrupt by talking" is on by default
beforeEach(() => {
  fx.settings = TALK_OVER;
  Object.assign(Ctx.prototype, { createGain: () => ({ gain: { value: 1 }, connect() {} }) });
  Object.defineProperty(Ctx.prototype, "currentTime", { configurable: true, get: () => fx.now / 1000, set() {} }); // recordTones sets it
});
afterEach(() => { for (const k of ["createGain", "currentTime"]) delete (Ctx.prototype as unknown as Record<string, unknown>)[k]; });

const track = (i = 0) => fx.streams[i]!.tracks[0]!;
let clips = 0;
const reply = (): VoiceEvent => ({ type: "voice", id: `k${++clips}`, text: "the build passed", at: 1, managerId: M, turn: `t${clips}`, seq: 0 });
const endOf = (ev: VoiceEvent): VoiceEvent => ({ ...ev, id: `${ev.id}e`, seq: 1, text: "", end: true });

async function begin() {
  const h = setup();
  h.c.start();
  await advance(500);
  expect(h.state()).toBe("listening");
  return h;
}
/** The whole reply: its one clip plays now. */
async function replies(): Promise<void> {
  const ev = reply();
  deliver(ev);
  deliver(endOf(ev));
  await advance(500);
}
const replyEnds = async () => { fx.sources.at(-1)!.onended!(); await advance(CONV.POST_PLAY_MS + 500); };
/** A conversation whose first turn was sent, its reply playing. */
async function speaking() {
  const h = await begin();
  await speak();
  await replies();
  expect(h.state()).toBe("speaking");
  return h;
}
/** A voice that keeps its level over the reply. */
const over = () => advance(BARGE.TRIGGER_MS + BARGE.CONFIRM_MS + 1_000);

describe("one microphone", () => {
  test("two turns with two replies: asked once, the same live track, a new recording each time", async () => {
    const h = await begin();
    for (let i = 0; i < 2; i++) {
      await speak();
      expect(h.sent).toHaveLength(i + 1);
      await replies();
      expect(h.state()).toBe("speaking");
      expect(recording()).toHaveLength(1);
      await replyEnds();
      expect(h.state()).toBe("listening");
      expect(track().stopped).toBe(false);
    }
    expect(fx.streams).toHaveLength(1);
    expect(new Set(fx.recs.map((r) => r.stream)).size).toBeGreaterThanOrEqual(6); // a turn, his adding and a reply, twice
    expect(recording()).toHaveLength(1);
    h.c.stop(null);
    expect(track().stopped).toBe(true);
    expect(recording()).toEqual([]);
    expect(fx.deviceEars.size).toBe(0);
  });

  test("it is asked for with echo cancellation and without gain control, in the first turn already", async () => {
    const media = navigator.mediaDevices, real = media.getUserMedia, asked: unknown[] = [];
    media.getUserMedia = (o) => { asked.push(o); return real.call(media, o); };
    const h = await begin();
    expect(asked).toEqual([{ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } }]);
    h.c.stop(null);
  });

  test("ended while it is still being opened: it is closed when it comes, also when a new conversation has begun", async () => {
    for (const again of [false, true]) {
      fx.streams.length = 0;
      const media = navigator.mediaDevices, real = media.getUserMedia, grant = Promise.withResolvers<void>();
      media.getUserMedia = async (o) => { await grant.promise; return real.call(media, o); };
      const h = setup();
      h.c.start();
      await advance(500);
      h.c.stop(null);
      media.getUserMedia = real;
      if (again) { h.c.start(); await advance(500); }
      const now = openMic();
      grant.resolve();
      await advance(100);
      expect(fx.streams).toHaveLength(again ? 2 : 1);
      expect(fx.streams.filter((s) => !s.tracks[0]!.stopped)).toEqual(again ? [now!] : []);
      h.c.stop(null);
      expect(allReleased()).toBe(true);
    }
  });

  test("Interrupt by talking off: closed when the reply begins, a new one for his turn", async () => {
    fx.settings = [...TALK_OVER, { key: "speech.bargeIn", value: false }];
    const h = await speaking();
    expect(fx.streams).toHaveLength(1);
    expect(track().stopped).toBe(true);
    await replyEnds();
    expect(h.state()).toBe("listening");
    expect(fx.streams).toHaveLength(2);
    expect(track(1).stopped).toBe(false);
    h.c.stop(null);
  });

  test("paused by him and gone on, with a reply in between: the same one", async () => {
    const h = await begin();
    h.c.pause();
    await advance(500);
    expect(h.state()).toBe("paused");
    expect(recording()).toHaveLength(1); // for "manager lanjut"
    await replies();
    expect(h.state()).toBe("speaking");
    expect(recording()).toEqual([]);
    await replyEnds();
    expect(h.state()).toBe("paused");
    fx.transcript = "manager lanjut";
    fx.level = LOUD; await advance(1_000);
    fx.level = QUIET; await advance(3_000);
    expect(h.state()).toBe("listening");
    expect(fx.streams).toHaveLength(1);
    expect(track().stopped).toBe(false);
    h.c.stop(null);
  });

  test("the voice paused in the middle of a reply: nothing is recorded, and the same one goes on", async () => {
    const h = await speaking();
    pauseSpeech();
    await advance(5_000);
    expect(recording()).toEqual([]);
    expect(track().stopped).toBe(false);
    resumeSpeech();
    await advance(500);
    expect(recording()).toHaveLength(1);
    fx.level = LOUD; await over();
    expect(h.state()).toBe("hearing");
    expect(fx.streams).toHaveLength(1);
    fx.level = QUIET;
    h.c.stop(null);
  });

  test("a send that failed: he speaks again into the same one", async () => {
    const states: ConvState[] = [], notes: (string | null)[] = [];
    const c = createConversation({ managerId: M, send: async () => false, working: () => false, onState: (s) => states.push(s), onNote: (n) => notes.push(n) });
    c.start();
    await advance(500);
    await speak();
    expect(notes.some((n) => n?.startsWith(SEND_FAILED))).toBe(true);
    expect(states.at(-1)).toBe("listening");
    expect(recording()).toHaveLength(1);
    expect(fx.streams).toHaveLength(1);
    c.stop(null);
  });
});

describe("the microphone goes away", () => {
  test("in his turn: the conversation ends and says so", async () => {
    const h = await begin();
    track().gone();
    expect(h.state()).toBe("off");
    expect(h.notes.at(-1)).toBe(micRecord.MIC_SAY.failed);
  });

  test("in a reply: only talking over it ends, and his turn opens a new one", async () => {
    const h = await speaking();
    track().gone();
    fx.level = LOUD; await over();
    fx.level = QUIET;
    expect(h.state()).toBe("speaking");
    expect(recording()).toEqual([]);
    expect(fx.streams).toHaveLength(1);
    await replyEnds();
    expect(h.state()).toBe("listening");
    expect(fx.streams).toHaveLength(2);
    h.c.stop(null);
  });

  test("between two turns: nothing ends, the next turn opens a new one, which an old end does not touch", async () => {
    const h = await begin();
    const written = Promise.withResolvers<void>();
    fx.transcribeGate = written.promise;
    fx.level = LOUD; await advance(1_000);
    fx.level = QUIET; await advance(CONV.END_SILENCE_MS + 200);
    expect(h.state()).toBe("transcribing");
    track().gone();
    expect(h.state()).toBe("transcribing");
    written.resolve();
    await advance(500);
    expect(h.sent).toEqual(["hello there"]);
    expect(h.state()).toBe("adding");
    expect(fx.streams).toHaveLength(2);
    track().onended?.(); // late, and for one that is not used any more
    expect(h.state()).toBe("adding");
    expect(track(1).stopped).toBe(false);
    h.c.stop(null);
  });

  test("the devices change three times in a turn: it keeps its microphone, the next turn opens a new one, once", async () => {
    const h = await begin();
    fx.level = LOUD; await advance(600);
    for (let i = 0; i < 3; i++) devicesChange();
    await advance(400);
    expect(h.state()).toBe("hearing");
    expect(fx.streams).toHaveLength(1);
    expect(track().stopped).toBe(false);
    fx.level = QUIET; await advance(CONV.END_SILENCE_MS + 200);
    expect(h.sent).toEqual(["hello there"]);
    expect(h.state()).toBe("adding");
    expect(fx.streams).toHaveLength(2);
    expect([track(0).stopped, track(1).stopped]).toEqual([true, false]);
    await replies();
    await replyEnds();
    expect(h.state()).toBe("listening");
    expect(fx.streams).toHaveLength(2);
    h.c.stop(null);
  });

  test("the devices change in a reply: it keeps its microphone, his turn after it has a new one", async () => {
    const h = await speaking();
    devicesChange();
    await advance(500);
    expect([fx.streams.length, track().stopped, recording().length]).toEqual([1, false, 1]);
    await replyEnds();
    expect([fx.streams.length, track().stopped]).toEqual([2, true]);
    h.c.stop(null);
  });

  test("silent since the reply: his turn opens a new one; silent in his turn: it stays", async () => {
    const h = await speaking();
    track().mute();
    await advance(500);
    expect([h.state(), fx.streams.length, track().stopped]).toEqual(["speaking", 1, false]);
    await replyEnds();
    expect(h.state()).toBe("listening");
    expect([fx.streams.length, track().stopped, track(1).stopped]).toEqual([2, true, false]);
    track(1).mute();
    await advance(2_000);
    expect([h.state(), fx.streams.length, track(1).stopped]).toEqual(["listening", 2, false]);
    h.c.stop(null);
  });

  test("a change that leaves the same microphones, as opening one can cause: the same one in every turn", async () => {
    const media = navigator.mediaDevices, real = media.getUserMedia;
    media.getUserMedia = async (o) => { const s = await real.call(media, o); devicesChange(fx.inputs); setTimeout(() => devicesChange(fx.inputs), 100); return s; };
    const h = await speaking();
    devicesChange(fx.inputs);
    await replyEnds();
    await speak();
    expect(h.sent).toHaveLength(2);
    expect([fx.streams.length, track().stopped]).toEqual([1, false]);
    h.c.stop(null);
  });

  test("the list of devices can't be read: every change counts", async () => {
    for (const enumerateDevices of [undefined, async () => { throw new Error("no"); }]) {
      fx.streams.length = 0;
      Object.assign(navigator.mediaDevices, { enumerateDevices });
      const h = await speaking();
      devicesChange(fx.inputs);
      await replyEnds();
      expect([fx.streams.length, track().stopped]).toEqual([2, true]);
      h.c.stop(null);
    }
  });
});

describe("createKept", () => {
  test("two who ask at the same moment get one; a refusal reaches both, and the next one asks again", async () => {
    const kept = createKept(), media = navigator.mediaDevices, real = media.getUserMedia;
    let calls = 0;
    media.getUserMedia = async () => { calls++; throw new Error("no"); };
    expect(await Promise.all([kept.open(), kept.open()].map((p) => p.catch((e: Error) => e.message)))).toEqual(["no", "no"]);
    expect([calls, fx.deviceEars.size]).toEqual([1, 0]);
    media.getUserMedia = real;
    const [a, b] = await Promise.all([kept.open(), kept.open()]);
    expect(a).toBe(b!);
    expect(fx.streams).toHaveLength(1);
    kept.drop();
    expect(allReleased()).toBe(true);
  });

  test("two changes at once: one new microphone, and what is still read about the old one does not touch it", async () => {
    const kept = createKept(), media = navigator.mediaDevices, read = media.enumerateDevices;
    const first = await kept.open();
    await advance(0);
    devicesChange();
    devicesChange();
    await advance(0);
    const slow = Promise.withResolvers<void>();
    media.enumerateDevices = async () => { await slow.promise; return read.call(media); };
    devicesChange(); // its list comes only after the microphone was replaced
    media.enumerateDevices = read;
    const second = await kept.open();
    expect(second).not.toBe(first);
    slow.resolve();
    await advance(0);
    expect(await kept.open()).toBe(second);
    expect(fx.streams.map((s) => s.tracks[0]!.stopped)).toEqual([true, false]);
    kept.drop();
  });

  test("who does not use it any more is not told that it ended", async () => {
    const kept = createKept();
    let told = 0;
    await kept.open();
    kept.use({ ended: () => { told++; } });
    kept.free();
    track().gone();
    expect(told).toBe(0);
    await kept.open();
    expect(fx.streams).toHaveLength(2);
    kept.use({ ended: () => { told++; } });
    track(1).gone();
    expect(told).toBe(1);
  });
});

describe("his turn is made louder", () => {
  const FAINT = 0.008; // under CONV.MIN_LEVEL

  test("a quiet voice is heard, recorded and shown louder in his turn, and raw over a reply", async () => {
    fx.lift = 6;
    const h = await begin();
    expect((recording()[0]!.stream as { lifted: boolean }).lifted).toBe(true);
    fx.level = FAINT; await advance(1_000);
    expect(h.state()).toBe("hearing");
    fx.level = QUIET / 4; await advance(CONV.END_SILENCE_MS + 200);
    expect(h.sent).toEqual(["hello there"]);
    await replies();
    expect(recording()[0]!.stream).toBe(fx.streams[0]!); // the microphone itself
    fx.level = FAINT; await over();
    expect(h.state()).toBe("speaking"); // too quiet to be more than our own reply
    fx.level = LOUD; await over();
    expect(h.state()).toBe("hearing");
    fx.level = QUIET;
    h.c.stop(null);
  });

  test("without the chain the same voice is not heard", async () => {
    const h = await begin();
    fx.level = FAINT; await advance(1_000);
    expect(h.state()).toBe("listening");
    h.c.stop(null);
  });

  test("the noise of the room is known on both sounds: neither silences the other", async () => {
    fx.lift = 6;
    const noise = 0.01; // 0.06 louder: three times that is more than his voice over the reply
    fx.level = 0.001; // it grows slowly, or a detector that knows no noise yet takes it for speech
    const h = await begin();
    for (let l = 0.0012; l < noise; l *= 1.05) { fx.level = l; await advance(500); }
    expect(h.state()).toBe("listening");
    fx.level = 0.08; await advance(1_000); // his voice, 0.48 louder
    expect(h.state()).toBe("hearing");
    fx.level = noise; await advance(CONV.END_SILENCE_MS + 300);
    expect(h.sent).toHaveLength(1);
    await replies();
    fx.level = 0.08; await over(); // 0.08 raw is under 3 × 0.06, the noise of the louder sound
    expect(h.state()).toBe("hearing");
    fx.level = noise; await advance(CONV.END_SILENCE_MS + 300);
    expect(h.sent).toHaveLength(2);
    await advance(2_000); // the next turn knows the louder noise: the room itself is not speech
    expect(h.states.at(-1)).toBe("adding");
    h.c.stop(null);
  });

  test("the louder sound ends with the turn, after the recorder's last piece; the microphone goes on", async () => {
    const h = await begin();
    const rec = recording()[0]!, louder = rec.stream.tracks[0]!, take = rec.ondataavailable!, atPiece: boolean[] = [];
    rec.ondataavailable = (e) => { atPiece.push(louder.stopped); take(e); };
    await speak();
    expect(h.sent).toEqual(["hello there"]);
    expect(atPiece).toEqual([false]);
    expect(louder.stopped).toBe(true);
    const adding = recording()[0]!.stream;
    expect(adding.lifted).toBe(true);
    await replies(); // his adding is thrown away
    expect(adding.tracks[0]!.stopped).toBe(true);
    await replyEnds();
    expect([fx.streams.length, track().stopped]).toEqual([1, false]);
    h.c.stop(null);
  });

  /** Runs `fn` while the audio context has `parts` instead of its own. */
  async function withParts(parts: Record<string, unknown>, fn: () => Promise<void>): Promise<void> {
    const proto = Ctx.prototype as unknown as Record<string, unknown>;
    const had = Object.fromEntries(Object.keys(parts).map((k) => [k, proto[k]]));
    Object.assign(proto, parts);
    try { await fn(); } finally { Object.assign(proto, had); }
  }

  test("a browser that can't make it louder: his turn works on the raw sound", async () => {
    for (const part of ["createDynamicsCompressor", "createMediaStreamDestination"]) {
      fx.streams.length = 0;
      await withParts({ [part]: undefined }, async () => {
        const h = await begin();
        expect(recording()[0]!.stream).toBe(fx.streams[0]!);
        await speak();
        expect(h.sent).toEqual(["hello there"]);
        await replies();
        await replyEnds();
        expect(h.state()).toBe("listening");
        expect([fx.streams.length, track().stopped]).toEqual([1, false]);
        h.c.stop(null);
      });
    }
  });

  test("no neural detector: the noise of a loud room, made louder, is no voice; the same level on the raw sound is one", async () => {
    const heardAt = async (level: number): Promise<ConvState> => {
      const h = await begin();
      fx.level = level; await advance(1_000);
      const s = h.state();
      fx.level = QUIET;
      h.c.stop(null);
      return s;
    };
    expect(await heardAt(0.02)).toBe("listening");
    expect(await heardAt(0.035)).toBe("hearing");
    await withParts({ createDynamicsCompressor: undefined }, async () => { expect(await heardAt(0.02)).toBe("hearing"); });
  });

  test("the noise of the raw sound is measured with the raw sound's least level, so his voice over the reply still pauses it", async () => {
    const h = await begin();
    fx.level = LOUD; await advance(1_000);
    fx.level = 0.02; await advance(CONV.END_SILENCE_MS + 200); // no voice when made louder, but not the room's noise either
    expect(h.sent).toHaveLength(1);
    fx.level = QUIET;
    await replies();
    fx.level = 0.05; await over();
    expect(h.state()).toBe("hearing");
    fx.level = QUIET;
    h.c.stop(null);
  });

  test("a microphone that can't be read at all: the conversation ends, says so and closes it", async () => {
    await withParts({ createAnalyser: () => { throw new Error("no"); } }, async () => {
      const h = setup();
      h.c.start();
      await advance(500);
      expect(h.state()).toBe("off");
      expect(h.notes.at(-1)).toBe(micRecord.MIC_SAY.failed);
      expect(fx.streams).toHaveLength(1);
      expect(track().stopped).toBe(true);
    });
  });

  test("the chain has the numbers of TURN_SOUND, in one channel", async () => {
    const made: Record<string, { value: number }>[] = [], outs: { channelCount: number }[] = [];
    const { createDynamicsCompressor: c, createMediaStreamDestination: o } = Ctx.prototype;
    Object.assign(Ctx.prototype, {
      createDynamicsCompressor(this: Ctx) { const n = c.call(this); made.push(n as never); return n; },
      createMediaStreamDestination(this: Ctx) { const n = o.call(this); outs.push(n); return n; },
    });
    try {
      const h = await begin();
      expect(made).toHaveLength(1);
      for (const [k, v] of Object.entries(TURN_SOUND)) expect(made[0]![k]!.value).toBe(v);
      expect(outs.at(-1)!.channelCount).toBe(1);
      h.c.stop(null);
    } finally {
      Object.assign(Ctx.prototype, { createDynamicsCompressor: c, createMediaStreamDestination: o });
    }
  });
});

describe("the page's own sound", () => {
  test("goneMs: the loudspeaker's delay and the room, 0 where the delay is unknown, never more than MAX_MS", () => {
    const at = (outputLatency?: number) => goneMs({ outputLatency } as AudioContext);
    expect([at(), at(NaN), at(0.1), at(2)]).toEqual([SOUND_GONE.ROOM_MS, SOUND_GONE.ROOM_MS, 100 + SOUND_GONE.ROOM_MS, SOUND_GONE.MAX_MS]);
  });

  test("the end of his turn's tone gives the detector nothing, though the recording runs", async () => {
    const tones = recordTones();
    try {
      fx.latency = 1; // the longest wait: 400 ms
      fx.level = () => (recording().length && fx.now < heardTo ? LOUD : QUIET);
      let heardTo = Infinity;
      const h = setup();
      h.c.start();
      while (!recording().length) await advance(10);
      expect(tones.at).toHaveLength(1);
      heardTo = fx.now + 340; // longer than a word needs to count as speech
      await advance(2_000);
      expect(h.states).not.toContain("hearing");
      expect(h.state()).toBe("listening");
      h.c.stop(null);
    } finally { tones.restore(); }
  });

  test("a word he begins in that time is in the clip from its start", async () => {
    const tones = recordTones();
    const cut = spyOn(micRecord, "trimClip"); // told which parts of the clip are speech
    try {
      fx.latency = 1;
      const h = setup();
      h.c.start();
      while (!recording().length) await advance(10);
      fx.level = LOUD; await advance(1_000); // at once
      expect(h.state()).toBe("hearing");
      fx.level = QUIET; await advance(CONV.END_SILENCE_MS + 200);
      expect(h.sent).toEqual(["hello there"]);
      expect(cut.mock.calls.map(([, speech]) => speech.map((s) => s.from))).toEqual([[0]]);
      h.c.stop(null);
    } finally { tones.restore(); cut.mockRestore(); }
  });

  test("a reply that begins under the tone: the tone neither pauses it nor is written down, his voice after it pauses it", async () => {
    const tones = recordTones();
    try {
      fx.latency = 1;
      const h = await speaking();
      const played = tones.at.length;
      fx.sources.at(-1)!.onended!();
      while (tones.at.length === played) await advance(10); // "your turn"
      const written = () => fx.fetched.filter((u) => u === "/api/speech/transcribe").length, before = written();
      const heardTo = fx.now + CUE.ms + SOUND_GONE.MAX_MS;
      fx.level = () => (fx.now < heardTo ? LOUD : QUIET); // our own tone, as the microphone hears it
      const ev = reply();
      deliver(ev);
      deliver(endOf(ev));
      await advance(50);
      expect(h.state()).toBe("speaking");
      expect(recording()).toHaveLength(1);
      await advance(2_000);
      expect(h.state()).toBe("speaking");
      expect(written()).toBe(before);
      fx.level = LOUD; await over();
      expect(h.state()).toBe("hearing");
      fx.level = QUIET;
      h.c.stop(null);
    } finally { tones.restore(); }
  });

  test("a sentence of the reply that ended just now makes nobody deaf over the next one", async () => {
    fx.latency = 1;
    const h = await begin();
    await speak();
    const a = reply(), b = { ...a, id: `${a.id}b`, seq: 1 };
    deliver(a);
    deliver(b);
    await advance(500);
    fx.sources.at(-1)!.onended!();
    await advance(0);
    pauseSpeech(); // so that the microphone is read anew
    resumeSpeech();
    await advance(0);
    expect(h.state()).toBe("speaking");
    fx.level = LOUD; await advance(BARGE.TRIGGER_MS + BARGE.CONFIRM_MS + 3 * CONV.TICK_MS);
    expect(h.state()).toBe("hearing");
    fx.level = QUIET;
    h.c.stop(null);
  });

  test("no tone and no reply before it: heard from the first reading", async () => {
    fx.settings = [{ key: "speech.cues.set", value: "off" }];
    fx.latency = 1;
    const h = setup();
    h.c.start();
    while (!recording().length) await advance(10);
    fx.level = LOUD;
    await advance(CONV.SPEECH_START_MS + 2 * CONV.TICK_MS);
    expect(h.state()).toBe("hearing");
    fx.level = QUIET;
    h.c.stop(null);
  });
});

describe("the detector's skip", () => {
  const run = (skipTo: number, from: number) => {
    const vad = createVad(0);
    for (let t = 50; t <= 2_000; t += 50) { if (t <= skipTo) vad.skip(t); else vad.feed(t >= from ? LOUD : QUIET, t); }
    return vad;
  };
  test("speech right after it reaches back to the recording's start, later speech does not", () => {
    expect(run(200, 0).segments()).toEqual([{ from: 0, to: 2_000 }]);
    expect(run(200, 200 + CONV.SEGMENT_GAP_MS).segments()).toEqual([{ from: 0, to: 2_000 }]);
    expect(run(200, 250 + CONV.SEGMENT_GAP_MS).segments()).toEqual([{ from: 250 + CONV.SEGMENT_GAP_MS, to: 2_000 }]);
    expect(run(0, 100).segments()).toEqual([{ from: 100, to: 2_000 }]);
  });
  test("a click right after it is still no speech", () => {
    const vad = createVad(0);
    for (let t = 50; t <= 200; t += 50) vad.skip(t);
    vad.feed(LOUD, 250);
    for (let t = 300; t <= 1_000; t += 50) vad.feed(QUIET, t);
    expect([vad.segments(), vad.heard()]).toEqual([[], 0]);
  });
});

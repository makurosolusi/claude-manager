import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createConversation } from "../src/web/lib/conversation.loop.ts";
import { CONV, CONV_SAY, type ConvState } from "../src/web/lib/conversation.vad.ts";
import { MIC_SAY } from "../src/web/lib/mic.record.ts";
import { onVoiceEvent, resetVoiceBrowser, type VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { SEQ_WAIT_MS } from "../src/web/lib/voice.queue.ts";
import { LIVE_FALLBACK } from "../src/web/lib/live.fallback.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { CUE, SENT_CUE } from "../src/web/lib/conversation.cue.ts";

// The conversation loop's state machine against fake browser parts: a hand-driven clock and timers, a fake mic (getUserMedia,
// MediaRecorder, an analyser whose level the test sets), a fake AudioContext whose reply sources end only when the test says so,
// and a fake dashboard (fetch) for the session, the speech check, voice replies, transcription and clips.

const g = globalThis as Record<string, unknown>;
const LOUD = 0.2;
const QUIET = 0.002;
const M = "m1";

// ---- clock and timers -----------------------------------------------------------------------------------------------------------
interface Timer { id: number; at: number; every: number | null; fn: () => void }
let now = 0;
let timers: Timer[] = [];
let nextId = 1;
const addTimer = (fn: () => void, ms: number | undefined, every: boolean) => {
  const id = nextId++;
  timers.push({ id, at: now + (ms ?? 0), every: every ? Math.max(1, ms ?? 1) : null, fn });
  return id;
};
const clearTimer = (id: unknown) => { timers = timers.filter((t) => t.id !== id); };
const flush = async () => { for (let i = 0; i < 25; i++) await new Promise<void>((r) => setImmediate(r)); };
async function advance(ms: number): Promise<void> {
  const until = now + ms;
  for (;;) {
    const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    now = Math.max(now, due.at);
    if (due.every) due.at += due.every;
    else timers = timers.filter((t) => t !== due);
    due.fn();
    await flush();
  }
  now = until;
  await flush();
}

// ---- mic ------------------------------------------------------------------------------------------------------------------------
let level = QUIET;
class Track { stopped = false; onended: (() => void) | null = null; stop() { this.stopped = true; } }
class Stream { tracks = [new Track()]; getTracks() { return this.tracks; } getAudioTracks() { return this.tracks; } }
let streams: Stream[] = [];
let recs: Rec[] = [];
class Rec {
  static isTypeSupported = () => true;
  constructor() { recs.push(this); }
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() { this.state = "recording"; }
  stop() {
    this.state = "inactive";
    queueMicrotask(() => { this.ondataavailable?.({ data: new Blob(["voice"]) }); this.onstop?.(); });
  }
}

// ---- audio out ------------------------------------------------------------------------------------------------------------------
let resumeHangs = false;
interface Source { started: boolean; stopped: boolean; onended: (() => void) | null }
let sources: Source[] = [];
let contexts: Ctx[] = [];
class Ctx {
  closed = false;
  destination = {};
  constructor() { contexts.push(this); }
  resume() { return resumeHangs ? new Promise<void>(() => {}) : Promise.resolve(); }
  close() { this.closed = true; return Promise.resolve(); }
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  createAnalyser() { return { fftSize: 0, getFloatTimeDomainData: (b: Float32Array) => b.fill(level) }; }
  decodeAudioData() { return Promise.resolve({ duration: 1 }); }
  createBufferSource() {
    const s = { buffer: null, started: false, stopped: false, onended: null, connect() {}, start() { s.started = true; }, stop() { s.stopped = true; } };
    sources.push(s);
    return s;
  }
}

// ---- dashboard ------------------------------------------------------------------------------------------------------------------
let transcript = "hello there";
let transcribeGate: Promise<void> | null = null;
let repliesFail = false;
let puts: unknown[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
let fetched: string[] = [];
async function fakeFetch(input: unknown, init?: RequestInit): Promise<Response> {
  const url = String(input);
  fetched.push(url);
  if (url === "/api/session") return json({ token: "tok" });
  if (url === "/api/speech") return json({ listenReady: true });
  if (url === "/api/config") return json({ settings: [] }); // live preview on (the default)
  if (url === "/api/voice/replies") {
    if (init?.method === "PUT") { puts.push(JSON.parse(String(init.body))); return json({ state: null }); }
    return repliesFail ? json({ error: "down" }, 500) : json({ state: { web: {}, telegram: null, ready: true, why: null } });
  }
  if (url === "/api/speech/transcribe") { if (transcribeGate) await transcribeGate; return json({ text: transcript }); }
  if (url.startsWith("/api/voice/clip/")) return new Response(new Blob(["mp3"]));
  return json({ error: `unexpected ${url}` }, 404);
}

// ---- harness --------------------------------------------------------------------------------------------------------------------
const saved = { window: g.window, MediaRecorder: g.MediaRecorder, fetch: g.fetch, setTimeout: g.setTimeout, clearTimeout: g.clearTimeout, setInterval: g.setInterval, clearInterval: g.clearInterval, nav: Object.getOwnPropertyDescriptor(globalThis, "navigator"), dateNow: Date.now };

beforeEach(() => {
  now = 1_000_000; timers = []; level = QUIET; streams = []; recs = []; sources = []; contexts = []; puts = []; fetched = [];
  transcript = "hello there"; transcribeGate = null; repliesFail = false; resumeHangs = false;
  Object.assign(g, { window: { AudioContext: Ctx, dispatchEvent: () => true }, MediaRecorder: Rec, fetch: fakeFetch,
    setTimeout: (fn: () => void, ms?: number) => addTimer(fn, ms, false), clearTimeout: clearTimer,
    setInterval: (fn: () => void, ms?: number) => addTimer(fn, ms, true), clearInterval: clearTimer });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: { getUserMedia: async () => { const s = new Stream(); streams.push(s); return s; } } } });
  Date.now = () => now;
  resetVoiceBrowser();
});
afterEach(() => {
  resetVoiceBrowser();
  Date.now = saved.dateNow;
  Object.assign(g, { window: saved.window, MediaRecorder: saved.MediaRecorder, fetch: saved.fetch, setTimeout: saved.setTimeout, clearTimeout: saved.clearTimeout, setInterval: saved.setInterval, clearInterval: saved.clearInterval });
  if (saved.nav) Object.defineProperty(globalThis, "navigator", saved.nav);
});

function setup(working = false) {
  const states: ConvState[] = [];
  const notes: (string | null)[] = [];
  const sent: string[] = [];
  const c = createConversation({ managerId: M, send: async (t) => { sent.push(t); return true; }, working: () => working, onState: (s) => states.push(s), onNote: (n) => notes.push(n) });
  const state = () => states.at(-1) ?? "off";
  return { c, states, notes, sent, state };
}
const clip = (id: string, managerId?: string): VoiceEvent => ({ type: "voice", id, text: "reply", at: 1, ...(managerId === undefined ? {} : { managerId }) });
/** Delivers a clip as the host's live event does; true when the conversation claimed it. */
function deliver(ev: VoiceEvent): boolean {
  let other = false;
  onVoiceEvent(ev, { visible: true, enqueue: () => { other = true; }, toast: () => { other = true; } });
  return !other;
}
/** Says something: quiet, speech, then the closing silence. */
async function speak(): Promise<void> {
  level = QUIET; await advance(500);
  level = LOUD; await advance(1000);
  level = QUIET; await advance(CONV.END_SILENCE_MS + 200);
}
const allReleased = () => streams.every((s) => s.tracks.every((t) => t.stopped));

describe("conversation loop", () => {
  test("a full turn: listening, hearing, sending, thinking, speaking, listening again", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    expect(h.states.slice(0, 2)).toEqual(["starting", "listening"]);
    expect(streams).toHaveLength(1);
    await speak();
    expect(h.states).toContain("hearing");
    expect(h.states).toContain("sending");
    expect(h.sent).toEqual(["hello there"]);
    expect(h.state()).toBe("thinking");
    expect(allReleased()).toBe(true); // the mic is closed while the manager answers
    expect(deliver(clip("c1", M))).toBe(true);
    await advance(0);
    expect(h.state()).toBe("speaking");
    expect(sources).toHaveLength(1);
    expect(sources[0]!.started).toBe(true);
    sources[0]!.onended!();
    await advance(CONV.POST_PLAY_MS);
    expect(h.state()).toBe("listening");
    expect(streams).toHaveLength(2);
    h.c.stop(CONV_SAY.stopped);
    expect(h.state()).toBe("off");
    expect(allReleased()).toBe(true);
    expect(contexts[0]!.closed).toBe(true);
    expect(puts).toEqual([{ scope: "web", managerId: M, on: false }]); // replies were off before: turned off again
    expect(h.notes.at(-1)).toBe(CONV_SAY.stopped);
  });

  const drive: Record<string, (h: ReturnType<typeof setup>) => Promise<void>> = {
    listening: async () => {},
    hearing: async () => { level = LOUD; await advance(500); },
    sending: async () => { transcribeGate = new Promise(() => {}); await speak(); },
    thinking: async () => { await speak(); },
    speaking: async () => { await speak(); deliver(clip("c1", M)); await advance(0); },
  };
  for (const [want, go] of Object.entries(drive)) {
    test(`stop while ${want} releases the mic and the audio, and nothing runs after`, async () => {
      const h = setup();
      h.c.start();
      await advance(0);
      await go(h);
      expect(h.state()).toBe(want as ConvState);
      const opened = streams.length;
      h.c.stop(CONV_SAY.stopped);
      expect(h.state()).toBe("off");
      expect(allReleased()).toBe(true);
      expect(sources.every((s) => !s.started || s.stopped)).toBe(true);
      expect(contexts[0]!.closed).toBe(true);
      level = LOUD;
      await advance(CONV.REPLY_WAIT_MS + CONV.REPLY_START_MS);
      expect(h.state()).toBe("off");
      expect(streams).toHaveLength(opened);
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
    expect(sources[0]!.stopped).toBe(true);
  });

  test("playback waits for the audio to resume, and the watchdog still frees a held context", async () => {
    resumeHangs = true;
    const h = setup();
    h.c.start();
    await advance(0);
    await speak();
    deliver(clip("c1", M));
    await advance(0);
    expect(h.state()).toBe("speaking");
    expect(sources).toHaveLength(0); // not started before resume()
    await advance(1000 + CONV.PLAY_GRACE_MS + CONV.POST_PLAY_MS);
    expect(h.state()).toBe("listening");
  });

  test("a stale session: stop and start during transcription, the old words are not sent", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    let open!: () => void;
    transcribeGate = new Promise((r) => { open = r; });
    await speak();
    expect(h.state()).toBe("sending");
    h.c.stop(CONV_SAY.stopped);
    transcribeGate = null;
    h.c.start();
    await advance(0);
    expect(h.state()).toBe("listening");
    const fresh = streams.at(-1)!;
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
    sources[0]!.onended!();
    await advance(CONV.POST_PLAY_MS);
    await speak();
    expect(deliver(clip("c2", M))).toBe(true);
    expect(deliver(clip("notice-1"))).toBe(false); // this host names its clips: an unnamed one is a notice
    expect(deliver(clip("c3", "other"))).toBe(false);
  });

  describe("a streamed reply", () => {
    const part = (id: string, seq: number, turn = "t1"): VoiceEvent => ({ type: "voice", id, text: "one sentence.", at: 1, managerId: M, turn, seq });
    const endOf = (seq: number, turn = "t1"): VoiceEvent => ({ type: "voice", id: `end-${turn}`, text: "", at: 1, managerId: M, turn, seq, end: true });
    const fetchedClips = () => fetched.filter((u) => u.startsWith("/api/voice/clip/")).map((u) => u.slice("/api/voice/clip/".length));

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
      sources[0]!.onended!();
      await advance(0);
      expect(sources).toHaveLength(2);
      expect(deliver(endOf(2))).toBe(true);
      await advance(CONV.POST_PLAY_MS);
      expect(h.state()).toBe("speaking"); // the last clip still plays
      sources[1]!.onended!();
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
      sources[0]!.onended!();
      await advance(CONV.POST_PLAY_MS);
      expect(h.state()).toBe("thinking"); // working, end not yet seen
      deliver(endOf(1));
      await advance(CONV.POST_PLAY_MS);
      expect(h.state()).toBe("listening");
      expect(h.notes).not.toContain(CONV_SAY.noReply);
    });

    test("a missing chunk is skipped after a short wait", async () => {
      const h = setup(true);
      h.c.start();
      await advance(0);
      await speak();
      deliver(part("c0", 0));
      deliver(part("c2", 2));
      await advance(0);
      sources[0]!.onended!();
      await advance(SEQ_WAIT_MS - 100);
      expect(sources).toHaveLength(1);
      await advance(100);
      expect(sources).toHaveLength(2);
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
      sources[0]!.onended!();
      await advance(0);
      sources[1]!.onended!();
      await advance(0);
      expect(fetchedClips()).toEqual(["a0", "a1", "b0"]);
      sources[2]!.onended!();
      await advance(CONV.POST_PLAY_MS);
      expect(h.state()).toBe("thinking"); // the new turn has not ended
    });
  });

  test("the mic track ending (unplugged, taken by the system) ends the conversation", async () => {
    const h = setup();
    h.c.start();
    await advance(0);
    streams[0]!.tracks[0]!.onended!();
    expect(h.state()).toBe("off");
    expect(h.notes.at(-1)).toBe(MIC_SAY.failed);
  });

  test("voice replies that could not be read count as off and are turned off at the end", async () => {
    repliesFail = true;
    const h = setup();
    h.c.start();
    await advance(0);
    expect(h.state()).toBe("listening");
    h.c.stop(CONV_SAY.stopped);
    await advance(0);
    expect(puts).toEqual([{ scope: "web", managerId: M, on: false }]);
  });

  test("no browser recognition: server previews only while the owner speaks, and the final text replaces them (T-811)", async () => {
    resetLiveOptions();
    const live: string[] = [];
    const sent: string[] = [];
    const c = createConversation({ managerId: M, send: async (t) => { sent.push(t); return true; }, working: () => false, onState: () => {}, onNote: () => {}, onLive: (t) => live.push(t) });
    const transcribed = () => fetched.filter((u) => u === "/api/speech/transcribe").length;
    const chunk = async () => { recs.at(-1)!.ondataavailable?.({ data: new Blob(["v"]) }); await advance(1000); };
    c.start();
    await advance(0);
    for (let i = 0; i < 5; i++) await chunk();
    expect(transcribed()).toBe(0); // the quiet before speech is never sent
    transcript = "hel";
    level = LOUD;
    await advance(CONV.SPEECH_START_MS + LIVE_FALLBACK.firstMs - 200);
    expect(transcribed()).toBe(0);
    await chunk();
    expect(transcribed()).toBe(1);
    expect(live.at(-1)).toBe("hel");
    for (let i = 0; i < 3; i++) await chunk();
    expect(transcribed()).toBe(2); // then one every everyMs
    transcript = "hello there";
    level = QUIET;
    await advance(CONV.END_SILENCE_MS + 200);
    expect(sent).toEqual(["hello there"]);
    expect(live.at(-1)).toBe("");
    const after = transcribed();
    await advance(10_000);
    expect(transcribed()).toBe(after); // the turn is over: no more previews
    c.stop(null);
  });

  test("a turn tone plays on the conversation's context before the mic opens, at the start and after a reply", async () => {
    const tones: number[] = [];
    const hzs: number[] = [];
    const param = { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} };
    Object.assign(Ctx.prototype, { currentTime: 0, createGain: () => ({ gain: param, connect() {} }),
      createOscillator: () => { const f = { ...param }; return { frequency: f, connect() {}, start: () => { tones.push(now); hzs.push(f.value); }, stop() {} }; } });
    try {
      const h = setup();
      h.c.start();
      await advance(0);
      expect([h.state(), tones.length, streams.length]).toEqual(["listening", 1, 0]); // the tone first, the mic still closed
      await advance(CUE.waitMs);
      expect(streams).toHaveLength(1);
      level = LOUD; await advance(CONV.SPEECH_START_MS + 50); // a short noise: too little speech, the turn is retried
      level = QUIET; await advance(CONV.END_SILENCE_MS + 100);
      expect([h.state(), tones.length, streams.length]).toEqual(["listening", 1, 2]); // the retry opens the mic again without a tone
      await speak();
      deliver(clip("c1", M));
      await advance(0);
      sources[0]!.onended!();
      await advance(CONV.POST_PLAY_MS);
      // one sent tone (two notes) for the real turn, none for the dropped clip, and a different pitch from the turn tone
      expect(hzs.slice(1, 3)).toEqual([...SENT_CUE.hz]);
      expect(SENT_CUE.hz).not.toContain(CUE.hz);
      expect([tones.length, streams.length]).toEqual([4, 2]);
      await advance(CUE.waitMs);
      expect(streams).toHaveLength(3);
      h.c.stop(null);
    } finally {
      for (const k of ["currentTime", "createGain", "createOscillator"]) delete (Ctx.prototype as unknown as Record<string, unknown>)[k];
    }
  });
});

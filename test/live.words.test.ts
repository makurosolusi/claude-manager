import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createServerPreview, startLivePreview } from "../src/web/lib/live.fallback.ts";
import type { Live } from "../src/web/lib/live.transcript.ts";
import { createLiveWords, LIVE_WORDS, type LiveWire, liveWordsNote, resetLiveWords } from "../src/web/lib/live.words.ts";
import { createPcm, PCM_FRAME, PCM_RATE, tapOf, toPcm16 } from "../src/web/lib/live.words.tap.ts";
import type { LiveServerFrame } from "../src/speech/speech.types.ts";

// OpenAI's live words in the page (live.words.ts): only speech is sent, a final text is used whole or not at all, and every failure hands over to the
// browser's recognition. The clock, the mic and the line to the host are the test's.

const realNow = Date.now;
let now = 0;
beforeEach(() => { now = 1_000_000; Date.now = () => now; resetLiveWords(); });
afterEach(() => { Date.now = realNow; });
const flush = () => new Promise<void>((r) => setImmediate(r));

const FRAME_MS = 40;
class Wire implements LiveWire {
  static all: Wire[] = [];
  binaryType = "";
  bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  bytes = 0;
  /** First sample of each frame sent, which the test uses as its number. */
  frames: number[] = [];
  texts: string[] = [];
  closed = false;
  constructor() { Wire.all.push(this); }
  send(d: string | Uint8Array<ArrayBuffer>) {
    if (typeof d === "string") this.texts.push(d);
    else { this.bytes += d.byteLength; this.frames.push(new DataView(d.buffer).getInt16(0, true)); }
  }
  close() { this.closed = true; }
  say(f: LiveServerFrame) { this.onmessage?.({ data: JSON.stringify(f) }); }
  async ready() { this.onopen?.(); await flush(); this.say({ type: "ready", model: "m" }); }
}

/** A recording the test drives: `run(ms, speaking)` gives a frame every 40 ms and a detector reading after each. */
async function recording({ tapFails = false, start = true, writer, atOnce }: { tapFails?: boolean; start?: boolean; writer?: "local"; atOnce?: boolean } = {}) {
  Wire.all = [];
  let give: ((pcm: Uint8Array<ArrayBuffer>) => void) | null = null;
  let n = 0;
  const segments: { from: number; to: number }[] = [];
  const vad = { quiet: (t: number) => (segments.length ? t - segments.at(-1)!.to : null), segments: () => segments };
  const words = createLiveWords({ writer, atOnce,
    tap: async (on) => { if (tapFails) throw new Error("no worklet"); give = on; return { close() { give = null; } }; }, wire: () => new Wire(), token: async () => "tok",
  });
  const seen: string[] = [];
  const fails: string[] = [];
  if (start) { words.start((t) => seen.push(t), (w) => fails.push(w)); await flush(); }
  const run = (ms: number, speaking: boolean) => {
    for (let t = 0; t < ms; t += FRAME_MS) {
      now += FRAME_MS;
      give?.(new Uint8Array(new Int16Array(PCM_FRAME).fill(++n).buffer));
      if (speaking) {
        const last = segments.at(-1);
        if (last && now - last.to <= 300) last.to = now; else segments.push({ from: now, to: now });
      }
      words.hear(vad);
    }
  };
  return { words, run, seen, fails, wire: () => Wire.all.at(-1)!, count: () => n };
}

describe("what is sent", () => {
  test("nothing while nobody speaks: not even a connection", async () => {
    const r = await recording();
    r.run(30_000, false);
    expect(Wire.all).toHaveLength(0);
    r.words.stop();
    expect(await r.words.final()).toBeNull();
  });

  test("speech with a moment before it, whole and in order, and no more once it is quiet; the hello carries the page's token", async () => {
    const r = await recording();
    r.run(2_000, false);
    r.run(400, true);
    const w = r.wire();
    expect(w.frames).toEqual([]); // the line is not ready: the audio waits
    await w.ready();
    expect(JSON.parse(w.texts[0]!)).toEqual({ type: "hello", token: "tok" });
    r.run(1_000, true);
    r.run(20_000, false);
    const first = 50 + 1 - LIVE_WORDS.preRollMs / FRAME_MS; // speech starts at frame 51
    expect(w.frames[0]).toBeGreaterThanOrEqual(Math.floor(first));
    expect(w.frames[0]).toBeLessThanOrEqual(Math.ceil(first) + 1);
    expect(w.frames).toEqual(w.frames.map((_, i) => w.frames[0]! + i));
    expect(w.frames.at(-1)! * FRAME_MS).toBeLessThanOrEqual(3_400 + LIVE_WORDS.hangMs + FRAME_MS);
  });

  test("a second stretch of speech: no frame twice", async () => {
    const r = await recording();
    r.run(1_000, false); r.run(500, true);
    await r.wire().ready();
    r.run(1_000, false); r.run(500, true); r.run(5_000, false); r.run(500, true);
    const f = r.wire().frames;
    expect(new Set(f).size).toBe(f.length);
    expect(f).toEqual([...f].sort((a, b) => a - b));
  });
});

describe("the final text", () => {
  async function spoken() {
    const r = await recording();
    r.run(1_000, false); r.run(1_000, true);
    await r.wire().ready();
    r.wire().say({ type: "delta", text: "cek " });
    r.wire().say({ type: "delta", text: "server" });
    return r;
  }

  test("live words while speaking, then the whole final text", async () => {
    const r = await spoken();
    expect(r.seen).toEqual(["cek", "cek server"]);
    expect(r.words.stop()).toBe("cek server");
    expect(r.wire().texts.at(-1)).toBe('{"type":"commit"}');
    r.wire().say({ type: "final", text: "Cek server.", bytes: r.wire().bytes });
    expect(await r.words.final()).toBe("Cek server.");
    expect(r.wire().closed).toBe(true);
  });

  test("words that correct themselves replace the ones before, never the final text of an earlier turn, and are not repeated after theirs", async () => {
    const r = await recording({ writer: "local" });
    r.run(1_000, false); r.run(1_000, true);
    const w = r.wire();
    await w.ready();
    w.say({ type: "words", text: "tolong cek surfer" });
    w.say({ type: "words", text: "tolong cek server" });
    expect(r.seen).toEqual(["tolong cek surfer", "tolong cek server"]);
    w.say({ type: "final", text: "Tolong cek server.", bytes: w.bytes });
    w.say({ type: "words", text: "lalu" });
    expect(r.seen.slice(2)).toEqual(["Tolong cek server.", "Tolong cek server. lalu"]);
    r.words.stop();
  });

  test("stopped before the line was ready: the waiting audio goes out, then the commit", async () => {
    const r = await recording();
    r.run(1_000, false); r.run(400, true);
    r.words.stop();
    await r.wire().ready();
    expect(r.wire().bytes).toBeGreaterThan(0);
    expect(r.wire().texts.at(-1)).toBe('{"type":"commit"}');
    r.wire().say({ type: "final", text: "Ya.", bytes: r.wire().bytes });
    expect(await r.words.final()).toBe("Ya.");
  });

  test("the host ends a quiet session and the next speech opens a new one: both parts, once each", async () => {
    const r = await spoken();
    const a = r.wire();
    r.run(5_000, false);
    a.say({ type: "final", text: "Cek server.", bytes: a.bytes });
    a.say({ type: "end", code: "idle", why: "quiet" });
    r.run(1_000, true);
    const b = r.wire();
    expect(b).not.toBe(a);
    await b.ready();
    b.say({ type: "delta", text: "lalu lapor" });
    expect(r.seen.at(-1)).toBe("Cek server. lalu lapor");
    r.words.stop();
    b.say({ type: "final", text: "Lalu lapor.", bytes: b.bytes });
    expect(await r.words.final()).toBe("Cek server. Lalu lapor.");
    expect(r.fails).toEqual([]);
  });

  const incomplete: [string, (r: Awaited<ReturnType<typeof spoken>>) => void][] = [
    ["covers less than what was said", (r) => { r.words.stop(); r.wire().say({ type: "final", text: "Cek.", bytes: r.wire().bytes - 2 }); r.wire().say({ type: "end", code: "max", why: "" }); }],
    ["is empty", (r) => { r.words.stop(); r.wire().say({ type: "final", text: "", bytes: r.wire().bytes }); }],
    ["never comes because the line drops", (r) => { r.words.stop(); r.wire().onclose!(); }],
    ["belongs to a session that failed", (r) => { r.wire().say({ type: "end", code: "cap", why: "the limit" }); r.words.stop(); }],
  ];
  for (const [name, act] of incomplete) {
    test(`a text that ${name} is not used: the recording is written down as usual`, async () => {
      const r = await spoken();
      act(r);
      expect(await r.words.final()).toBeNull();
    });
  }

  test("speech from before the mic was tapped is known to be missing", async () => {
    const r = await recording();
    r.run(1_000, true); // at once: the pre-roll reaches back before the tap
    await r.wire().ready();
    r.words.stop();
    expect(await r.words.final()).toBeNull();
  });
});

describe("a dictation", () => {
  test("a minute of it, the first word at once: the line is open before it, every frame of speech goes once, and all texts are there once", async () => {
    const r = await recording({ writer: "local", atOnce: true });
    expect(Wire.all).toHaveLength(1);
    const w = r.wire();
    await w.ready();
    const said: string[] = [];
    for (let i = 1, before = 0; i <= 20; i++, before = w.bytes) {
      r.run(2_000, true);
      r.run(1_000, false);
      said.push(`Kalimat ${i}.`);
      if (i === 20) {
        r.words.stop();
        expect(r.words.miss()).toBeNull();
      }
      w.say({ type: "final", text: said.at(-1)!, bytes: w.bytes - before });
    }
    expect(await r.words.final()).toBe(said.join(" "));
    expect(w.frames[0]).toBe(1);
    expect(w.frames).toEqual([...new Set(w.frames)].sort((a, b) => a - b));
    for (let i = 0; i < 20; i++) expect(w.frames).toContain(i * 75 + 1); // the first frame of each sentence (2 s and 1 s of 40 ms)
  });

  test("Stop says why no text can come: the line was not ready, or speech came before the audio was read", async () => {
    const slow = await recording({ writer: "local", atOnce: true });
    slow.run(1_000, true);
    slow.words.stop();
    expect([slow.words.miss(), await slow.words.final(), slow.wire().closed]).toEqual(["not-ready", null, true]);
    const unheard = await recording({ writer: "local", atOnce: true });
    await unheard.wire().ready();
    unheard.words.hear({ quiet: () => 0, segments: () => [{ from: now - 100, to: now }] });
    unheard.words.stop();
    expect([unheard.words.miss(), await unheard.words.final()]).toEqual(["missed-start", null]);
  });
});

describe("when it fails the usual way goes on", () => {
  function chain(words: Awaited<ReturnType<typeof recording>>["words"]) {
    let say: ((t: string, f: boolean) => void) | null = null;
    const browser: Live = { start: (on) => { say = on; }, stop: () => "" };
    const shown: string[] = [];
    const notes: string[] = [];
    const p = startLivePreview({ live: words, browser, gated: true, onText: (t) => shown.push(t), onReason: (l) => notes.push(l),
      server: (cb) => createServerPreview({ ...cb, type: "audio/webm", send: async () => ({ text: "" }) }) });
    return { p, shown, notes, browser: () => say };
  }

  test("the words are credited to who wrote them: the owner's own server when the host says so, else OpenAI", async () => {
    const r = await recording({ start: false });
    const c = chain(r.words);
    await flush();
    r.run(1_000, false); r.run(500, true);
    await r.wire().ready();
    expect(c.p.by).toBe("openai"); // an older host doesn't say
    r.wire().say({ type: "ready", model: "m", by: "server" });
    expect(c.p.by).toBe("server");
    c.p.stop();
  });

  test("a failure while speaking: one note, the words so far stay and the browser adds to them", async () => {
    const r = await recording({ start: false });
    const c = chain(r.words);
    expect([c.p.mode, c.browser()]).toEqual(["live", null]);
    await flush();
    r.run(1_000, false); r.run(500, true);
    await r.wire().ready();
    r.wire().say({ type: "delta", text: "tolong cek" });
    r.wire().say({ type: "end", code: "cap", why: "this month's limit for live voice ($10) is reached" });
    expect(c.p.mode).toBe("browser");
    expect(c.notes).toEqual(["Live words are off: this month's limit for live voice ($10) is reached. Talking goes on the usual way."]);
    c.browser()!("server", false);
    expect(c.shown).toEqual(["tolong cek", "tolong cek server"]);
    expect(c.p.stop()).toBe("tolong cek server");
    expect(await c.p.final()).toBeNull();
  });

  test("this computer fails: the browser goes on and nobody is told, not even after a failure that was told", async () => {
    expect(liveWordsNote("the limit")).toContain("the limit");
    const r = await recording({ start: false, writer: "local" });
    const c = chain(r.words);
    await flush();
    r.run(1_000, false); r.run(500, true);
    expect(c.p.by).toBe("local"); // before the host says so
    r.wire().say({ type: "end", code: "provider", why: "it could not start" });
    expect([c.p.mode, c.notes]).toEqual(["browser", []]);
    c.p.stop();
    expect(await c.p.final()).toBeNull();
  });

  test("no audio from the mic, a dropped line, a refusal: each hands over; the same reason is told once", async () => {
    const a = await recording({ tapFails: true, start: false });
    const ca = chain(a.words);
    await flush();
    expect(ca.p.mode).toBe("browser");
    expect(ca.notes).toHaveLength(1);
    for (const told of [1, 0]) {
      const r = await recording({ start: false });
      const c = chain(r.words);
      await flush();
      r.run(1_000, false); r.run(300, true);
      r.wire().onclose!();
      expect(c.p.mode).toBe("browser");
      expect(c.notes).toHaveLength(told);
    }
  });
});

describe("the mic's audio", () => {
  const sine = (rate: number, s: number) => Float32Array.from({ length: rate * s }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / rate) * 0.5);
  for (const rate of [48_000, 44_100, 24_000, 16_000]) {
    test(`${rate} Hz becomes 24 kHz with the pitch kept`, () => {
      const out: number[] = [];
      const pcm = createPcm(rate, (b) => { expect(b.byteLength).toBe(PCM_FRAME * 2); out.push(...new Int16Array(b.buffer)); });
      const s = sine(rate, 1);
      for (let i = 0; i < s.length; i += 1_024) pcm.push(s.subarray(i, i + 1_024));
      pcm.flush();
      expect(Math.abs(out.length - PCM_RATE)).toBeLessThanOrEqual(PCM_FRAME * 2);
      const crossings = out.slice(1).filter((v, i) => v >= 0 && out[i]! < 0).length;
      expect(Math.abs(crossings - 440)).toBeLessThanOrEqual(3);
    });
  }

  test("samples are 16-bit little-endian and never overflow; a browser without worklets says so", async () => {
    expect([...toPcm16(Float32Array.from([0, 1, -1, 2]))]).toEqual([0, 0, 0xff, 0x7f, 0x01, 0x80, 0xff, 0x7f]);
    expect(tapOf({} as AudioNode)(() => {})).rejects.toThrow("this browser can't hand over");
  });
});

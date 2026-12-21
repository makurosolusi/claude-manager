import { describe, expect, test } from "bun:test";
import { createServerPreview, LIVE_FALLBACK, liveReason, rateLimited, startLivePreview, type PreviewAnswer } from "../src/web/lib/live.fallback.ts";
import { createLive, finalWords, type Live, type Recognition } from "../src/web/lib/live.transcript.ts";
import { previewSend, TRANSCRIBE_PATH } from "../src/web/lib/mic.record.ts";
import { LIVE_NOTE } from "../src/web/components/live.preview.row.tsx";

// A send that the test answers by hand; every call is kept with the audio it got.
function manualSend() {
  const calls: { clip: Blob; answer: (a: PreviewAnswer) => void }[] = [];
  const send = (clip: Blob) => new Promise<PreviewAnswer>((answer) => calls.push({ clip, answer }));
  return { calls, send };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

// Timers driven by the test: `advance(ms)` runs what is due.
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const jobs = new Map<number, { at: number; fn: () => void; every: number | null }>();
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number) => { jobs.set(++seq, { at: now + ms, fn, every: null }); return seq; },
      clearTimeout: (h: never) => { jobs.delete(h as number); },
      setInterval: (fn: () => void, ms: number) => { jobs.set(++seq, { at: now + ms, fn, every: ms }); return seq; },
      clearInterval: (h: never) => { jobs.delete(h as number); },
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...jobs.entries()].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, j] = due;
        now = j.at;
        if (j.every === null) jobs.delete(id); else j.at += j.every;
        j.fn();
      }
      now = end;
    },
    get pending() { return jobs.size; },
  };
}

// A browser Live driven by the test.
function fakeBrowser() {
  let say: ((t: string, f: boolean) => void) | null = null;
  let fail: ((why: string) => void) | undefined;
  let words = "";
  const b = {
    stopped: 0,
    start(onText: (t: string, f: boolean) => void, onFail?: (why: string) => void) { say = onText; fail = onFail; },
    stop() { b.stopped++; return words; },
    hear(t: string) { words = t; say?.(t, false); },
    fail(why: string) { fail?.(why); },
  };
  return b as typeof b & Live;
}

describe("createServerPreview", () => {
  test("sends every chunk from the start joined into one file of the recorder's type", async () => {
    const { calls, send } = manualSend();
    const seen: string[] = [];
    const p = createServerPreview({ send, onText: (t) => seen.push(t), onFail: () => {}, type: "audio/webm" });
    p.add(new Blob(["head"])); p.add(new Blob(["-a"]));
    void p.tick();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.clip.type).toBe("audio/webm");
    expect(await calls[0]!.clip.text()).toBe("head-a");
    calls[0]!.answer({ text: " halo " });
    await flush();
    p.add(new Blob(["-b"]));
    void p.tick();
    expect(await calls[1]!.clip.text()).toBe("head-a-b");
    calls[1]!.answer({ text: "halo dunia" });
    await flush();
    expect(seen).toEqual(["halo", "halo dunia"]);
  });

  test("at most one request in flight, and nothing new means no request", async () => {
    const { calls, send } = manualSend();
    const p = createServerPreview({ send, onText: () => {}, onFail: () => {}, type: "audio/webm" });
    void p.tick(); // nothing recorded yet
    expect(calls).toHaveLength(0);
    p.add(new Blob(["a"]));
    void p.tick(); void p.tick(); p.add(new Blob(["b"])); void p.tick();
    expect(calls).toHaveLength(1);
    calls[0]!.answer({ text: "x" });
    await flush();
    void p.tick();
    expect(calls).toHaveLength(2);
    calls[1]!.answer({ text: "y" });
    await flush();
    void p.tick(); // no chunk since
    expect(calls).toHaveLength(2);
  });

  test("stops on stop: no more requests, and a late answer is dropped", async () => {
    const { calls, send } = manualSend();
    const seen: string[] = [];
    const p = createServerPreview({ send, onText: (t) => seen.push(t), onFail: () => {}, type: "audio/webm" });
    p.add(new Blob(["a"]));
    void p.tick();
    p.stop();
    calls[0]!.answer({ text: "late" });
    await flush();
    p.add(new Blob(["b"]));
    void p.tick();
    expect(calls).toHaveLength(1);
    expect(seen).toEqual([]);
  });

  test("capped per clip", async () => {
    let n = 0;
    const p = createServerPreview({ send: async () => { n++; return { text: "x" }; }, onText: () => {}, onFail: () => {}, type: "audio/webm", max: 3 });
    for (let i = 0; i < 6; i++) { p.add(new Blob([String(i)])); await p.tick(); }
    expect(n).toBe(3);
    expect(p.sent).toBe(3);
    expect(LIVE_FALLBACK).toMatchObject({ everyMs: 3000, max: 12 }); // Groq's free tier: ~20 requests a minute, one kept for the final text
  });

  test("silence keeps going; another refusal ends the previews with its reason", async () => {
    const answers: PreviewAnswer[] = [{ error: "Nothing heard.", code: "silence" }, { error: "The audio could not be read.", code: "type" }, { text: "never" }];
    let n = 0;
    const fails: string[] = [];
    const p = createServerPreview({ send: async () => answers[n++]!, onText: () => {}, onFail: (w) => fails.push(w), type: "audio/webm" });
    for (let i = 0; i < 3; i++) { p.add(new Blob([String(i)])); await p.tick(); }
    expect(n).toBe(2);
    expect(fails).toEqual(["The audio could not be read."]);
  });

  test("a rate-limit answer stops the previews quietly (no reason line), keeping the budget for the final text", async () => {
    const limits: PreviewAnswer[] = [
      { error: "Every provider is at its limit.", code: "rate" },
      { error: "Writing it down failed (429)." },
      { error: "Groq rate limit reached", code: "failed" },
    ];
    for (const limit of limits) {
      let n = 0;
      const fails: string[] = [];
      const p = createServerPreview({ send: async () => (n++ === 0 ? limit : { text: "never" }), onText: () => {}, onFail: (w) => fails.push(w), type: "audio/webm" });
      for (let i = 0; i < 3; i++) { p.add(new Blob([String(i)])); await p.tick(); }
      expect([n, fails]).toEqual([1, []]);
    }
    expect(rateLimited({ error: "An accurate failure", code: "failed" })).toBe(false);
  });
});

describe("startLivePreview", () => {
  const serverWith = (send: (clip: Blob) => Promise<PreviewAnswer>) =>
    (cb: { onText: (t: string) => void; onFail: (w: string) => void }) => createServerPreview({ ...cb, send, type: "audio/webm" });

  test("a browser error (network: a Chromium browser without Google's speech service) hands over to the server every 3 s", async () => {
    const t = fakeTimers();
    const { calls, send } = manualSend();
    const b = fakeBrowser();
    const seen: string[] = [];
    const reasons: string[] = [];
    const live = startLivePreview({ browser: b, server: serverWith(send), onText: (x) => seen.push(x), onReason: (r) => reasons.push(r), timers: t.timers });
    live.add(new Blob(["h"]));
    b.fail("the browser's speech recognition failed (network)");
    expect(live.mode).toBe("server");
    expect(b.stopped).toBe(1);
    t.advance(LIVE_FALLBACK.everyMs - 1);
    expect(calls).toHaveLength(0);
    t.advance(1);
    expect(calls).toHaveLength(1);
    calls[0]!.answer({ text: "halo" });
    await flush();
    expect(seen).toEqual(["halo"]);
    b.hear("ignored"); // the browser is out now
    expect(seen).toEqual(["halo"]);
    expect(live.stop()).toBe("halo");
    expect(t.pending).toBe(0);
    live.add(new Blob(["x"]));
    t.advance(10_000);
    expect(calls).toHaveLength(1);
    expect(reasons).toEqual([]);
  });

  test("no browser words within the grace time: the server takes over", () => {
    const t = fakeTimers();
    const { calls, send } = manualSend();
    const b = fakeBrowser();
    const live = startLivePreview({ browser: b, server: serverWith(send), onText: () => {}, onReason: () => {}, timers: t.timers });
    live.add(new Blob(["a"]));
    t.advance(LIVE_FALLBACK.graceMs - 1);
    expect(live.mode).toBe("browser");
    t.advance(1);
    expect(live.mode).toBe("server");
    t.advance(LIVE_FALLBACK.everyMs);
    expect(calls).toHaveLength(1);
    live.stop();
  });

  test("browser words in time: the browser stays and nothing is sent", () => {
    const t = fakeTimers();
    const { calls, send } = manualSend();
    const b = fakeBrowser();
    const seen: string[] = [];
    const live = startLivePreview({ browser: b, server: serverWith(send), onText: (x) => seen.push(x), onReason: () => {}, timers: t.timers });
    live.add(new Blob(["a"]));
    t.advance(1000);
    b.hear("halo");
    t.advance(20_000);
    expect(live.mode).toBe("browser");
    expect(calls).toHaveLength(0);
    expect(seen).toEqual(["halo"]);
    expect(live.stop()).toBe("halo");
  });

  test("a browser with no recognition goes straight to the server", () => {
    const t = fakeTimers();
    const { calls, send } = manualSend();
    const live = startLivePreview({ browser: createLive({ ctor: null }), server: serverWith(send), onText: () => {}, onReason: () => {}, timers: t.timers });
    expect(live.mode).toBe("server");
    live.add(new Blob(["a"]));
    t.advance(LIVE_FALLBACK.everyMs);
    expect(calls).toHaveLength(1);
    live.stop();
  });

  test("neither path works: one line in the mic status says why", async () => {
    const t = fakeTimers();
    const reasons: string[] = [];
    const noServer = startLivePreview({ browser: createLive({ ctor: null }), server: null, onText: () => {}, onReason: (r) => reasons.push(r), timers: t.timers });
    expect(noServer.mode).toBe("none");
    expect(reasons).toEqual([liveReason("this browser has no speech recognition")]);
    const failing = startLivePreview({ browser: createLive({ ctor: null }), server: serverWith(async () => ({ error: "No key.", code: "no-key" })), onText: () => {}, onReason: (r) => reasons.push(r), timers: t.timers });
    failing.add(new Blob(["a"]));
    t.advance(LIVE_FALLBACK.everyMs);
    await flush();
    expect(failing.mode).toBe("none");
    expect(reasons[1]).toBe(liveReason("the listening provider could not preview it (No key.)"));
    expect(t.pending).toBe(0);
  });

  test("the final transcript replaces the server preview", async () => {
    const t = fakeTimers();
    const live = startLivePreview({ browser: null, server: serverWith(async () => ({ text: "halo dnia" })), onText: () => {}, onReason: () => {}, timers: t.timers });
    live.add(new Blob(["a"]));
    t.advance(LIVE_FALLBACK.everyMs);
    await flush();
    const words = live.stop();
    expect(words).toBe("halo dnia");
    expect(finalWords({ text: "halo dunia" }, words)).toBe("halo dunia");
    expect(finalWords({ error: "x" }, words)).toBe("halo dnia");
  });
});

describe("previewSend", () => {
  test("posts the clip to the plain transcribe route (fake fetch, no provider)", async () => {
    const seen: { url: string; type: string | null; seconds: string | null }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      const h = new Headers(init.headers);
      seen.push({ url, type: h.get("content-type"), seconds: h.get("x-audio-seconds") });
      return Response.json({ text: "halo" });
    }) as unknown as typeof fetch;
    const out = await previewSend(new Blob(["a"], { type: "audio/webm;codecs=opus" }), 2.04, fake);
    expect(out).toEqual({ text: "halo", notice: null });
    expect(seen).toEqual([{ url: TRANSCRIBE_PATH, type: "audio/webm", seconds: "2" }]);
  });
});

describe("createLive onFail", () => {
  class Fake implements Recognition {
    static made: Fake[] = [];
    static throwOnStart = false;
    lang = ""; continuous = false; interimResults = false;
    onresult: Recognition["onresult"] = null; onerror: Recognition["onerror"] = null; onend: Recognition["onend"] = null;
    constructor() { Fake.made.push(this); }
    start() { if (Fake.throwOnStart) throw new Error("boom"); }
    stop() {}
  }
  test("a fatal error is reported once; no-speech is not", () => {
    Fake.made = []; Fake.throwOnStart = false;
    const fails: string[] = [];
    createLive({ ctor: Fake }).start(() => {}, (w) => fails.push(w));
    Fake.made[0]!.onerror?.({ error: "no-speech" });
    Fake.made[0]!.onend?.();
    Fake.made[1]!.onerror?.({ error: "network" });
    Fake.made[1]!.onerror?.({ error: "network" });
    expect(fails).toEqual(["the browser's speech recognition failed (network)"]);
  });
  test("no recognition, or one that throws on start, is reported", () => {
    Fake.made = []; Fake.throwOnStart = true;
    const fails: string[] = [];
    createLive({ ctor: null }).start(() => {}, (w) => fails.push(w));
    createLive({ ctor: Fake }).start(() => {}, (w) => fails.push(w));
    expect(fails).toEqual(["this browser has no speech recognition", "the browser's speech recognition would not start (boom)"]);
  });
  test("the Voice page says the fallback uses the listening provider at a small cost", () => {
    expect(LIVE_NOTE).toContain("listening provider every 3 seconds");
    expect(LIVE_NOTE).toContain("small extra cost");
  });
});

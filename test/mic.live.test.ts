import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { MicButton } from "../src/web/components/mic.button.tsx";
import { TryListen } from "../src/web/components/speech.try.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { resetLiveWords } from "../src/web/lib/live.words.ts";
import { MIC_SAY, micError, type MicHeard, TRANSCRIBE_PATH, useMic, WARM_EVERY_MS, WARM_PATH } from "../src/web/lib/mic.record.ts";
import { resetListenCheck } from "../src/web/lib/speech.client.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// A press of the mic from start to text, in the chat and in Settings › Voice › Try it. The real page code runs; the microphone, the
// recorder, the clip's decoder and our own host are the test's.

/** What happened, in order: "ask" the permission question, "live" the final words asked for, "decode" the clip, and each POST's path. */
let log: string[] = [];
let settings: { key: string; value: unknown }[];
let warm: () => Response;
let writes: boolean; // the host writes the live words
let readyMs: number, finalMs: number, uploadMs: number; // how late the line is ready, its final text comes, and the clip is written down
let config: Promise<void>, question: Promise<void>; // the settings answer, and so does the owner to the permission question
let refused: Error | null; // he said no
let listens: boolean; // the files for listening are here
let clipAnswer: () => Response;
let uploads: { why: string | null; ms: number; aborted: boolean }[] = [];
let contexts = { made: 0, closed: 0 };
let sockets: Socket[] = [];
let taps: { port: { onmessage: ((e: { data: Float32Array }) => void) | null } }[] = [];
let level = 0;
let stoppedTracks = 0;
const roots: Root[] = [];
const g = globalThis as unknown as Record<string, unknown>;
let restoreDom = () => {};
const FAKED = ["fetch", "MediaRecorder", "AudioContext", "AudioWorkletNode", "OfflineAudioContext", "WebSocket"] as const;
const real = FAKED.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
const realMedia = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");

/** The host's end: ready after hello, "halo dunia" while audio comes, and all of it as final text after a commit. */
class Socket {
  binaryType = ""; bufferedAmount = 0; bytes = 0; closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() { sockets.push(this); setTimeout(() => (writes ? this.onopen?.() : this.onclose?.()), 0); }
  say(f: object) { this.onmessage?.({ data: JSON.stringify(f) }); }
  send(d: string | Uint8Array) {
    if (typeof d !== "string") { this.bytes += d.byteLength; this.say({ type: "words", text: "halo" }); return; }
    const type = (JSON.parse(d) as { type: string }).type;
    if (type === "hello") setTimeout(() => this.say({ type: "ready", model: "m", by: "local" }), readyMs);
    if (type === "commit") { log.push("live"); setTimeout(() => this.say({ type: "final", text: "halo dunia", bytes: this.bytes }), finalMs); }
  }
  close() { this.closed = true; }
}
class Recorder {
  static isTypeSupported = () => true;
  state = "inactive"; mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() { this.state = "recording"; }
  stop() { this.state = "inactive"; queueMicrotask(() => { this.ondataavailable?.({ data: new Blob([new Uint8Array([1])]) }); this.onstop?.(); }); }
}
class Context {
  state = "running"; sampleRate = 48_000; destination = {};
  audioWorklet = { addModule: async () => {} };
  constructor() { contexts.made++; }
  createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: (b: Float32Array) => b.fill(level) }; }
  createMediaStreamSource() { return { context: this, connect() {} }; }
  async close() { contexts.closed++; }
}

beforeAll(() => {
  restoreDom = installTinyDom();
  Object.assign(g, {
    MediaRecorder: Recorder, AudioContext: Context, WebSocket: Socket,
    AudioWorkletNode: class { port = { onmessage: null, postMessage() {} }; constructor(_c: unknown, kind: string) { if (kind === "cm-live-frames") taps.push(this); } connect() {} disconnect() {} },
    OfflineAudioContext: class { async decodeAudioData() { log.push("decode"); return { getChannelData: () => new Float32Array(16_000).fill(0.2) }; } },
    fetch: (async (input: string, init?: RequestInit) => {
      const path = String(input).split("?")[0]!;
      if (path === "/api/session") return Response.json({ write: true, token: "t" }); // test-only token
      if (path === "/api/config") return config.then(() => Response.json({ settings }));
      if (path === "/api/speech") return Response.json({ listenReady: listens, speakReady: true, live: { source: "local", onlyHere: "ready" } });
      if (init?.method !== "POST") throw new Error(`not in this test: ${path}`);
      log.push(path);
      if (path === WARM_PATH) return warm();
      const head = new Headers(init.headers);
      const up = { why: head.get("x-live"), ms: Number(head.get("x-live-ms")), aborted: false };
      uploads.push(up);
      await new Promise<void>((done, stop) => {
        setTimeout(done, uploadMs);
        init.signal?.addEventListener("abort", () => { up.aborted = true; stop(new Error("aborted")); });
      });
      return clipAnswer();
    }) as unknown as typeof fetch,
  });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => { log.push("ask"); await question; if (refused) throw refused; return { getTracks: () => [{ stop: () => stoppedTracks++ }] }; } } });
});
beforeEach(() => {
  [log, sockets, taps, level, stoppedTracks, writes] = [[], [], [], 0, 0, true];
  [readyMs, finalMs, uploadMs, refused, listens, uploads, contexts] = [0, 5, 0, null, true, [], { made: 0, closed: 0 }];
  [config, question] = [Promise.resolve(), Promise.resolve()];
  clipAnswer = () => Response.json({ text: "from the clip", via: "local", ms: 7, notice: null });
  settings = [{ key: "ownerLanguage", value: "Indonesian" },{ key: "speech.livePreview", value: true }];
  warm = () => Response.json({ state: "warming" });
  resetSession(); resetLiveOptions(); resetLiveWords(); resetListenCheck();
});
afterEach(() => { flushSync(() => { for (const r of roots.splice(0)) r.unmount(); }); });
afterAll(async () => {
  await Bun.sleep(20); // React still looks at the window after its last draw
  for (const [k, d] of real) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
  if (realMedia) Object.defineProperty(navigator, "mediaDevices", realMedia); else delete (navigator as unknown as Record<string, unknown>).mediaDevices;
  resetSession(); resetLiveOptions(); resetLiveWords(); resetListenCheck();
  restoreDom();
});

const draw = (what: ReturnType<typeof createElement>): HTMLElement => {
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  flushSync(() => root.render(what));
  return box;
};
/** The microphone for `ms`: speech, but quiet for the first `quietMs` (a person speaks once he sees that it records). */
async function talk(ms = 1_300, quietMs = 400): Promise<void> {
  for (let t = 0; t < ms; t += 20) { level = t < quietMs ? 0 : 0.3; await Bun.sleep(20); for (const n of taps) n.port.onmessage?.({ data: new Float32Array(1024).fill(0.3) }); }
}
/** Waits until `ok`, two seconds at most. */
async function until(ok: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 2_000; !ok(); await Bun.sleep(5)) if (Date.now() > end) throw new Error(`never came: ${what}`);
}

let mic: ReturnType<typeof useMic>;
let texts: string[], words: string[], heard: MicHeard[];
/** The chat's mic, as mic.button.tsx uses it. */
function chat(): HTMLElement {
  [texts, words, heard] = [[], [], []];
  function Chat() { mic = useMic({ onText: (t) => texts.push(t), onLive: (t) => words.push(t), onHeard: (h) => heard.push(h) }); return null; }
  return draw(createElement(Chat));
}
async function record(): Promise<void> {
  mic.toggle();
  await until(() => mic.state === "recording", "the recording");
  await talk();
}
/** Presses the button whose words look like `label` now. */
const pressNow = (box: HTMLElement, label: RegExp) => press(box, label.exec(box.textContent!)![0]);

test("the click itself opens the microphone and its reader, this computer gets ready beside it; live words are the text and the clip is never decoded", async () => {
  chat();
  mic.toggle();
  expect([log, contexts.made]).toEqual([["ask"], 1]); // before the click is over
  await until(() => mic.state === "recording", "the recording");
  await talk();
  expect(words).toContain("halo");
  mic.toggle();
  await until(() => texts.length > 0, "the text");
  expect(texts).toEqual(["halo dunia"]);
  expect(heard[0]).toMatchObject({ text: "halo dunia", via: "local" });
  expect(log).toEqual(["ask", WARM_PATH, "live"]);
  expect((await heard[0]!.clip()).blob.type).toBe("audio/wav"); // cut only now that it is wanted, and once
  await heard[0]!.clip();
  expect(log).toEqual(["ask", WARM_PATH, "live", "decode"]);
});

test("without live words the clip is cut and sent, and a warm-up that is refused stops nothing", async () => {
  writes = false;
  warm = () => Response.json({ error: "no" }, { status: 409 });
  chat();
  await record();
  mic.toggle();
  await until(() => texts.length > 0, "the text");
  expect(texts).toEqual(["from the clip"]);
  expect(log.filter((l) => l !== "live")).toEqual(["ask", WARM_PATH, "decode", TRANSCRIBE_PATH]);
  expect(mic.message).toBeNull();
});

test("left while recording: the mic and the line close and nothing is sent or decoded; silence is not sent either", async () => {
  finalMs = 60_000; // the line closes without waiting for its text
  chat();
  await record();
  flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
  await until(() => sockets.every((s) => s.closed), "the line closed");
  expect([stoppedTracks > 0, texts]).toEqual([true, []]);
  expect(log.filter((l) => l !== "live")).toEqual(["ask", WARM_PATH]);

  level = 0;
  log = [];
  chat();
  mic.toggle();
  await until(() => mic.state === "recording", "the recording");
  await Bun.sleep(800);
  mic.toggle();
  await until(() => mic.message !== null, "a sentence");
  expect([mic.message, texts, log]).toEqual([MIC_SAY.quiet, [], ["ask", WARM_PATH]]);
});

test("a word said at the click, over before the settings answer, is whole in the live text", async () => {
  const answer = Promise.withResolvers<void>();
  config = answer.promise;
  chat();
  mic.toggle();
  await until(() => mic.state === "recording", "the recording");
  await talk(500, 0);
  await talk(700, 700); // quiet again
  expect(sockets).toHaveLength(0);
  answer.resolve();
  await until(() => (sockets[0]?.bytes ?? 0) > 0, "the audio from before the line");
  expect(sockets[0]!.bytes).toBeGreaterThanOrEqual(25 * 1_024 - 1_920); // its 25 readings at 24 kHz, but for a frame still filling
  mic.toggle();
  await until(() => texts.length > 0, "the text");
  expect([texts, uploads]).toEqual([["halo dunia"], []]);
});

test("Stop before the line is ready: the clip goes at once and says why; the line closes", async () => {
  readyMs = 60_000;
  chat();
  await record();
  mic.toggle();
  await until(() => texts.length > 0, "the text");
  expect(texts).toEqual(["from the clip"]);
  expect(uploads).toMatchObject([{ why: "not-ready", aborted: false }]);
  expect(uploads[0]!.ms).toBeLessThan(200);
  expect(sockets.map((s) => s.closed)).toEqual([true]);
});

test("a late final text: the clip is sent too, and the first whole answer is the text, once", async () => {
  finalMs = 900;
  chat();
  await record();
  mic.toggle();
  await until(() => texts.length > 0, "the clip's text");
  expect(uploads).toMatchObject([{ why: "timeout", aborted: false }]);
  expect(uploads[0]!.ms).toBeGreaterThanOrEqual(395);
  expect(sockets[0]!.closed).toBe(true);
  await Bun.sleep(700); // the final text would have come
  expect(texts).toEqual(["from the clip"]);

  [finalMs, uploadMs, uploads] = [600, 1_500, []];
  chat();
  await record();
  mic.toggle();
  await until(() => texts.length > 0, "the live text");
  expect([texts, uploads.map((u) => u.aborted)]).toEqual([["halo dunia"], [true]]);

  [uploadMs, uploads, clipAnswer] = [0, [], () => Response.json({ error: "no", code: "failed" }, { status: 422 })];
  chat();
  await record();
  mic.toggle();
  await until(() => texts.length > 0, "the live text after the clip failed");
  expect([texts, uploads.length, mic.message]).toEqual([["halo dunia"], 1, null]);
}, 15_000);

test("pressed twice while the microphone still opens: it goes off, nothing is sent, and the next press works", async () => {
  const answer = Promise.withResolvers<void>();
  question = answer.promise;
  chat();
  mic.toggle();
  mic.toggle();
  answer.resolve();
  await until(() => stoppedTracks > 0, "the microphone off");
  await Bun.sleep(50);
  expect([mic.state, mic.message, texts, uploads, sockets, contexts.closed]).toEqual(["idle", null, [], [], [], 1]);
  await record();
  mic.toggle();
  await until(() => texts.length > 0, "the text");
  expect(texts).toEqual(["halo dunia"]);
});

test("the real buttons while the microphone still opens: a second click or Esc cancels, and Esc is left alone otherwise", async () => {
  const keys = new Set<(e: object) => void>();
  const page = window as unknown as Record<"addEventListener" | "removeEventListener", unknown>;
  const { addEventListener: add, removeEventListener: remove } = page;
  page.addEventListener = (type: string, fn: (e: object) => void) => { if (type === "keydown") keys.add(fn); };
  page.removeEventListener = (_type: string, fn: (e: object) => void) => { keys.delete(fn); };
  /** Presses Esc; true when the button took it. */
  const esc = () => { let taken = false; for (const fn of [...keys]) fn({ key: "Escape", preventDefault: () => { taken = true; } }); return taken; };
  const talkBox = () => draw(createElement(MicButton, { onText: (t: string) => texts.push(t) }));
  const cases = [
    { box: talkBox, start: "Talk", cancel: (b: HTMLElement) => press(b, "Cancel") },
    { box: talkBox, start: "Talk", cancel: () => expect(esc()).toBe(true) },
    { box: tryBox, start: "Record up to 30 seconds", cancel: (b: HTMLElement) => press(b, "Cancel") },
  ];
  try {
    texts = [];
    for (const c of cases) {
      const answer = Promise.withResolvers<void>();
      [question, stoppedTracks, contexts] = [answer.promise, 0, { made: 0, closed: 0 }];
      const box = c.box();
      const before = markupOf(box);
      expect(esc()).toBe(false);
      press(box, c.start);
      await until(() => markupOf(box).includes("Cancel") && (c.box === tryBox || keys.size > 0), "Cancel");
      expect(markupOf(box).split("<BUTTON").find((b) => b.includes("Cancel"))).not.toContain(' disabled="'); // `press` does not look
      c.cancel(box);
      answer.resolve();
      await until(() => stoppedTracks > 0, "the microphone off");
      await Bun.sleep(50);
      expect(markupOf(box)).toBe(before); // idle again, no message
      expect([stoppedTracks, contexts, texts, uploads, sockets, esc()]).toEqual([1, { made: 1, closed: 1 }, [], [], [], false]);
    }
  } finally { Object.assign(page, { addEventListener: add, removeEventListener: remove }); }
});

test("no files to listen with, or the microphone refused: the sentence for it, everything off and nothing sent", async () => {
  listens = false;
  chat();
  mic.toggle();
  await until(() => mic.message !== null && mic.state === "idle", "the sentence");
  await until(() => stoppedTracks > 0 && contexts.closed > 0, "the microphone off");
  expect([mic.message, mic.code, texts, uploads]).toEqual([MIC_SAY.noKey, "no-key", [], []]);

  [listens, contexts] = [true, { made: 0, closed: 0 }];
  resetListenCheck();
  refused = Object.assign(new Error("no"), { name: "NotAllowedError" });
  chat();
  mic.toggle();
  await until(() => mic.message !== null, "the sentence");
  expect([mic.message, mic.state, contexts, texts, uploads]).toEqual([micError(refused), "idle", { made: 1, closed: 1 }, [], []]);
});

/** Runs `during` with the 45 s timers in the test's hands; returns them as {run, stopped}. */
async function warmTimers(during: () => Promise<void>): Promise<{ run: () => void; stopped: () => boolean }[]> {
  const [set, clear] = [globalThis.setInterval, globalThis.clearInterval];
  const held: { run: () => void; stopped: () => boolean }[] = [];
  const ended = new Set<unknown>();
  globalThis.setInterval = ((fn: () => void, ms: number) => {
    if (ms !== WARM_EVERY_MS) return set(fn, ms);
    const id = set(() => {}, 1_000_000);
    held.push({ run: fn, stopped: () => ended.has(id) });
    return id;
  }) as typeof setInterval;
  globalThis.clearInterval = ((id: never) => { ended.add(id); clear(id); }) as typeof clearInterval;
  try { await during(); } finally { Object.assign(globalThis, { setInterval: set, clearInterval: clear }); }
  return held;
}

test("a long recording without live words asks this computer to stay ready every 45 seconds, until Stop; with live words it needn't", async () => {
  settings = [{ key: "speech.livePreview", value: false }];
  const held = await warmTimers(async () => {
    chat();
    await record();
  });
  expect(held).toHaveLength(1);
  held[0]!.run(); // 45 s
  held[0]!.run(); // 90 s
  await until(() => log.filter((l) => l === WARM_PATH).length === 3, "the two later warm-ups");
  const { clearInterval: clear } = globalThis;
  const ended: unknown[] = [];
  globalThis.clearInterval = ((id: never) => { ended.push(id); clear(id); }) as typeof clearInterval;
  try {
    mic.toggle();
    await until(() => texts.length > 0, "the text");
  } finally { globalThis.clearInterval = clear; }
  expect(texts).toEqual(["from the clip"]);
  expect(ended.length).toBeGreaterThanOrEqual(3); // the clock, the end and the warm-up

  settings = [];
  resetLiveOptions();
  expect(await warmTimers(async () => { chat(); await record(); })).toHaveLength(0);
});

const tryBox = () => draw(createElement(TryListen, { disabled: false }));

test("Try it: ready from the start, words in the card while he talks, Stop with the time, then the text and how long it took", async () => {
  const box = tryBox();
  await until(() => log.length > 0, "the first warm-up");
  expect(log).toEqual([WARM_PATH]);
  press(box, "Record up to 30 seconds");
  await until(() => box.textContent!.includes("Stop · 0:00"), "the Stop button");
  await talk();
  expect(box.textContent).toContain("“halo”Listening…");
  pressNow(box, /Stop · 0:01/);
  await until(() => box.textContent!.includes("“halo dunia”"), "the text");
  expect(box.textContent).toMatch(/“halo dunia”This computer · 0(?:\.\d)? s$/);
  expect(log).toEqual([WARM_PATH, "ask", WARM_PATH, "live"]);
});

test("Try it with live words off: the clip goes to this computer, with no word about it", async () => {
  settings = [{ key: "speech.livePreview", value: false }];
  const box = tryBox();
  press(box, "Record up to 30 seconds");
  await until(() => box.textContent!.includes("Stop · "), "the Stop button");
  await talk();
  pressNow(box, /Stop · 0:0\d/);
  await until(() => box.textContent!.includes("“from the clip”"), "the text");
  expect(sockets).toHaveLength(0);
  expect(log.slice(-2)).toEqual(["decode", "/api/speech/try/listen"]);
  expect(box.textContent).not.toContain("Live words");
});
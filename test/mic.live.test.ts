import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { TryListen } from "../src/web/components/speech.try.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { resetLiveWords } from "../src/web/lib/live.words.ts";
import { MIC_SAY, type MicHeard, TRANSCRIBE_PATH, useMic, WARM_PATH } from "../src/web/lib/mic.record.ts";
import { resetListenCheck } from "../src/web/lib/speech.client.ts";
import type { SpeechModel } from "../src/web/lib/speech.models.client.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// A press of the mic from start to text, in the chat and in Settings › Voice › Try it. The real page code runs; the microphone, the
// recorder, the clip's decoder and our own host are the test's.

const LOCAL: SpeechModel = { id: "local-stt", provider: "local", role: "listen", name: "Listening here", languages: null, voices: [], price: null, source: "builtin" };
const OPENAI: SpeechModel = { ...LOCAL, id: "whisper-1", provider: "openai", name: "Whisper 1" };
const name = (id: string) => (id === "local" ? "This computer" : "OpenAI");

/** What happened, in order: "ask" the permission question, "live" the final words asked for, "decode" the clip, and each POST's path. */
let log: string[] = [];
let settings: { key: string; value: unknown }[];
let warm: () => Response;
let writes: boolean; // the host writes the live words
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
    if (type === "hello") setTimeout(() => this.say({ type: "ready", model: "m", by: "local" }), 0);
    if (type === "commit") { log.push("live"); setTimeout(() => this.say({ type: "final", text: "halo dunia", bytes: this.bytes }), 5); }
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
  createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: (b: Float32Array) => b.fill(level) }; }
  createMediaStreamSource() { return { context: this, connect() {} }; }
  async close() {}
}

beforeAll(() => {
  restoreDom = installTinyDom();
  Object.assign(g, {
    MediaRecorder: Recorder, AudioContext: Context, WebSocket: Socket,
    AudioWorkletNode: class { port = { onmessage: null }; constructor(_c: unknown, kind: string) { if (kind === "cm-live-frames") taps.push(this); } connect() {} disconnect() {} },
    OfflineAudioContext: class { async decodeAudioData() { log.push("decode"); return { getChannelData: () => new Float32Array(16_000).fill(0.2) }; } },
    fetch: (async (input: string, init?: RequestInit) => {
      const path = String(input).split("?")[0]!;
      if (path === "/api/session") return Response.json({ write: true, token: "t" }); // test-only token
      if (path === "/api/config") return Response.json({ settings });
      if (path === "/api/speech") return Response.json({ listenReady: true, speakReady: true, live: { source: "local", onlyHere: "ready" } });
      if (init?.method !== "POST") throw new Error(`not in this test: ${path}`);
      log.push(path);
      return path === WARM_PATH ? warm() : Response.json({ text: "from the clip", via: "local", ms: 7, notice: null });
    }) as unknown as typeof fetch,
  });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => { log.push("ask"); return { getTracks: () => [{ stop: () => stoppedTracks++ }] }; } } });
});
beforeEach(() => {
  [log, sockets, taps, level, stoppedTracks, writes] = [[], [], [], 0, 0, true];
  settings = [{ key: "ownerLanguage", value: "Indonesian" }, { key: "speech.live", value: "local" }, { key: "speech.livePreview", value: true }];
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
/** 1.3 seconds of the microphone: the first 400 ms quiet (a person speaks once he sees that it records), then speech. */
async function talk(): Promise<void> {
  for (let t = 0; t < 1_300; t += 20) { level = t < 400 ? 0 : 0.3; await Bun.sleep(20); for (const n of taps) n.port.onmessage?.({ data: new Float32Array(1024).fill(0.3) }); }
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

test("the press asks this computer to get ready before the permission question; live words are the text and the clip is never decoded", async () => {
  chat();
  await record();
  expect(log.indexOf(WARM_PATH)).toBeLessThan(log.indexOf("ask"));
  expect(words).toContain("halo");
  mic.toggle();
  await until(() => texts.length > 0, "the text");
  expect(texts).toEqual(["halo dunia"]);
  expect(heard[0]).toMatchObject({ text: "halo dunia", via: "local" });
  expect(log).toEqual([WARM_PATH, "ask", "live"]);
  expect((await heard[0]!.clip()).blob.type).toBe("audio/wav"); // cut only now that it is wanted, and once
  await heard[0]!.clip();
  expect(log).toEqual([WARM_PATH, "ask", "live", "decode"]);
});

test("without live words the clip is cut and sent, and a warm-up that is refused stops nothing", async () => {
  writes = false;
  warm = () => Response.json({ error: "no" }, { status: 409 });
  chat();
  await record();
  mic.toggle();
  await until(() => texts.length > 0, "the text");
  expect(texts).toEqual(["from the clip"]);
  expect(log.filter((l) => l !== "live")).toEqual([WARM_PATH, "ask", "decode", TRANSCRIBE_PATH]);
  expect(mic.message).toBeNull();
});

test("left while recording: the mic and the line close and nothing is sent or decoded; silence is not sent either", async () => {
  chat();
  await record();
  flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
  await until(() => sockets.every((s) => s.closed), "the line closed");
  expect([stoppedTracks > 0, texts]).toEqual([true, []]);
  expect(log.filter((l) => l !== "live")).toEqual([WARM_PATH, "ask"]);

  level = 0;
  log = [];
  chat();
  mic.toggle();
  await until(() => mic.state === "recording", "the recording");
  await Bun.sleep(800);
  mic.toggle();
  await until(() => mic.message !== null, "a sentence");
  expect([mic.message, texts, log]).toEqual([MIC_SAY.quiet, [], [WARM_PATH, "ask"]]);
});

const tryBox = (target: SpeechModel) => draw(createElement(TryListen, { target, name, disabled: false }));

test("Try it on this computer: ready from the start, words in the card while he talks, Stop with the time, then the text, how long it took and free", async () => {
  const box = tryBox(LOCAL);
  await until(() => log.length > 0, "the first warm-up");
  expect(log).toEqual([WARM_PATH]);
  press(box, "Record up to 30 seconds");
  await until(() => box.textContent!.includes("Stop · 0:00"), "the Stop button");
  await talk();
  expect(box.textContent).toContain("“halo”Listening…");
  pressNow(box, /Stop · 0:01/);
  await until(() => box.textContent!.includes("“halo dunia”"), "the text");
  expect(box.textContent).toMatch(/“halo dunia”This computer · Listening here · 0(?:\.\d)? s · free$/);
  expect(log).toEqual([WARM_PATH, WARM_PATH, "ask", "live"]);
});

test("Try it without live words, or with someone else writing them: the clip goes to this computer, with no word about it", async () => {
  settings = [{ key: "speech.live", value: "openai" }];
  const box = tryBox(LOCAL);
  press(box, "Record up to 30 seconds");
  await until(() => box.textContent!.includes("Stop · "), "the Stop button");
  await talk();
  pressNow(box, /Stop · 0:0\d/);
  await until(() => box.textContent!.includes("“from the clip”"), "the text");
  expect(sockets).toHaveLength(0);
  expect(log.slice(-2)).toEqual(["decode", "/api/speech/try/listen"]);
  expect(box.textContent).not.toContain("Live words");
});

test("Try it with another provider stays as it was: five seconds, no live words, this computer is not asked", async () => {
  const box = tryBox(OPENAI);
  press(box, "Record 5 seconds");
  await until(() => box.textContent!.includes("Listening… 5"), "the recording");
  await talk();
  pressNow(box, /Listening… \d/);
  await until(() => box.textContent!.includes("“from the clip”"), "the text");
  expect(sockets).toHaveLength(0);
  expect(log).toEqual(["ask", "decode", "/api/speech/try/listen"]);
});

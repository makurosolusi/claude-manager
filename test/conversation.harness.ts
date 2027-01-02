import { afterEach, beforeEach } from "bun:test";
import { stopConversation } from "../src/web/lib/conversation.app.ts";
import { createConversation } from "../src/web/lib/conversation.loop.ts";
import { CONV, type ConvState } from "../src/web/lib/conversation.vad.ts";
import { onVoiceEvent, resetVoiceBrowser, type VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { resetCuePrefs } from "../src/web/lib/cue.options.ts";
import { resetBargeIn } from "../src/web/lib/conversation.bargein.ts";
import { resetEndOnLeave } from "../src/web/lib/conversation.leave.ts";
import { listenVoice } from "../src/web/lib/voice.keys.ts";
import { resetSpeechStop } from "../src/web/lib/voice.stop.ts";
import { setHeld } from "../src/web/lib/held.client.ts";
import { resetSubtitles } from "../src/web/lib/subtitle.store.ts";
import type { RepliesState } from "../src/web/lib/voice.replies.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

// Fake browser parts for the conversation loop's tests: a hand-driven clock and timers, a fake mic (getUserMedia, MediaRecorder, an
// analyser whose level the test sets), a fake AudioContext whose reply sources end only when the test says so, and a fake dashboard
// (fetch) for the session, the speech check, voice replies, transcription and clips. `useConversationFakes()` installs them per test;
// the test reads and sets them through `fx`.

const g = globalThis as Record<string, unknown>;
export const LOUD = 0.2;
export const QUIET = 0.002;
export const M = "m1";

class Track {
  stopped = false;
  readyState = "live";
  muted = false;
  onmute: (() => void) | null = null;
  device = fx.device;
  onended: (() => void) | null = null;
  stop() { this.stopped = true; this.readyState = "ended"; }
  getSettings() { return { deviceId: this.device }; }
  /** The microphone is unplugged, or the system takes it. */
  gone() { this.readyState = "ended"; this.onended?.(); }
  /** It gives silence from now on, though it is still open. */
  mute() { this.muted = true; this.onmute?.(); }
}
/** `lifted`: what comes out of the chain that makes his turn louder, not a microphone. */
export class Stream { lifted = false; tracks = [new Track()]; getTracks() { return this.tracks; } getAudioTracks() { return this.tracks; } }
/** `from`: the offset in seconds it started at (a resumed clip plays on from where it paused). */
export interface Source { started: boolean; stopped: boolean; from: number; onended: (() => void) | null }
interface Timer { id: number; at: number; every: number | null; fn: () => void }

const NO_PRINT: (type: string) => unknown = () => ({ print: null });

export const fx = {
  now: 0,
  /** The mic's (and the reply's) level now; a function is read on every tick. */
  level: QUIET as number | (() => number),
  /** How many times louder the sound is behind the chain of his turn (1: as if it did nothing). */
  lift: 1,
  /** The output's delay in seconds, as the AudioContext says it. */
  latency: 0,
  /** Who listens for a change of the devices. */
  deviceEars: new Set<() => void>(),
  /** The names of the microphones enumerateDevices lists. */
  inputs: ["Built-in"],
  peers: [] as Peer[],
  /** The loopback's peers connect. */
  pairs: true,
  streams: [] as Stream[],
  recs: [] as Rec[],
  sources: [] as Source[],
  contexts: [] as Ctx[],
  puts: [] as unknown[],
  fetched: [] as string[],
  transcript: "hello there",
  transcribeGate: null as Promise<void> | null,
  /** POST /api/speech/transcribe answers this 422 body instead of `transcript`. */
  transcribeFail: null as { error: string; code: string } | null,
  repliesFail: false,
  /** The host has voice replies on for M already. */
  repliesOn: false,
  /** PUT /api/voice/replies fails; `putGate` holds its answer until resolved. */
  putFail: false,
  putGate: null as Promise<void> | null,
  resumeHangs: false,
  /** GET /api/config rows: DEFAULT_SETTINGS unless a test sets its own. */
  settings: [] as { key: string; value: unknown }[],
  /** GET /api/speech: whether this computer can write the live words now. */
  liveHere: "waiting",
  /** The microphone the next getUserMedia opens. */
  device: "mic-1",
  /** What POST /api/speech/voice answers to a sound of this type; a number is an HTTP status. No print unless a test makes one up. */
  voice: NO_PRINT,
};
/** The soft cue set, whose tones the older tests count (the default robot set is tested on its own), and talk-over off: the older tests
 *  check that the mic is closed while a reply plays (talk-over, on by default, is tested in conversation.bargein.loop.test.ts). */
export const DEFAULT_SETTINGS = [{ key: "speech.cues.set", value: "soft" }, { key: "speech.bargeIn", value: false }];

// ---- clock and timers -----------------------------------------------------------------------------------------------------------
let timers: Timer[] = [];
let nextId = 1;
const addTimer = (fn: () => void, ms: number | undefined, every: boolean) => {
  const id = nextId++;
  timers.push({ id, at: fx.now + (ms ?? 0), every: every ? Math.max(1, ms ?? 1) : null, fn });
  return id;
};
const clearTimer = (id: unknown) => { timers = timers.filter((t) => t.id !== id); };
const flush = async () => { for (let i = 0; i < 25; i++) await new Promise<void>((r) => setImmediate(r)); };
export async function advance(ms: number): Promise<void> {
  const until = fx.now + ms;
  for (;;) {
    const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    fx.now = Math.max(fx.now, due.at);
    if (due.every) due.at += due.every;
    else timers = timers.filter((t) => t !== due);
    due.fn();
    await flush();
  }
  fx.now = until;
  await flush();
}

// ---- mic ------------------------------------------------------------------------------------------------------------------------
export class Rec {
  static isTypeSupported = () => true;
  constructor(readonly stream: Stream) { fx.recs.push(this); }
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  private waiting: (() => void)[] = [];
  addEventListener(_type: "dataavailable", fn: () => void) { this.waiting.push(fn); }
  private data() { this.ondataavailable?.({ data: new Blob(["voice"]) }); this.waiting.splice(0).forEach((f) => f()); }
  start() { this.state = "recording"; }
  requestData() { queueMicrotask(() => this.data()); }
  stop() {
    this.state = "inactive";
    queueMicrotask(() => { this.data(); this.onstop?.(); });
  }
}

// ---- audio out ------------------------------------------------------------------------------------------------------------------
const levelNow = () => (typeof fx.level === "function" ? fx.level() : fx.level);
/** An audio node that knows whether the sound reaching it was made louder. */
class Sound {
  constructor(public lifted = false) {}
  connect(to?: { lifted?: boolean }) { if (to instanceof Sound && this.lifted) to.lifted = true; }
  disconnect() {}
}
export class Ctx {
  get outputLatency() { return fx.latency; }
  closed = false;
  destination = {};
  constructor() { fx.contexts.push(this); }
  resume() { return fx.resumeHangs ? new Promise<void>(() => {}) : Promise.resolve(); }
  close() { this.closed = true; return Promise.resolve(); }
  createMediaStreamSource() { return new Sound(); }
  createDynamicsCompressor() {
    return Object.assign(new Sound(true), { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 } });
  }
  createAnalyser() {
    const node = Object.assign(new Sound(), { fftSize: 0, getFloatTimeDomainData: (b: Float32Array) => b.fill(levelNow() * (node.lifted ? fx.lift : 1)) });
    return node;
  }
  createMediaStreamDestination() { return Object.assign(new Sound(), { channelCount: 2, stream: Object.assign(new Stream(), { lifted: true }) }); }
  decodeAudioData() { return Promise.resolve({ duration: 1 }); }
  createBufferSource() {
    const s: Source & Record<string, unknown> = { buffer: null, started: false, stopped: false, from: 0, onended: null, connect() {},
      start(_when = 0, offset = 0) { s.started = true; s.from = offset; }, stop() { s.stopped = true; } };
    fx.sources.push(s);
    return s;
  }
}

/** The reply's loopback (conversation.out.ts): two local peers that pair at once unless `fx.pairs` is false. */
export class Peer {
  connectionState = "new";
  other: Peer | null = null;
  closed = false;
  tracks: unknown[] = [];
  onicecandidate: ((e: { candidate: unknown }) => void) | null = null;
  ontrack: ((e: { streams: unknown[]; track: unknown }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  constructor() { fx.peers.push(this); if (fx.peers.length % 2 === 0) { this.other = fx.peers.at(-2)!; this.other.other = this; } }
  addTrack(track: unknown) { this.tracks.push(track); return { getParameters: () => ({ encodings: [{}] }), setParameters: async () => {} }; }
  async createOffer() { return { type: "offer", sdp: "o" }; }
  async createAnswer() { return { type: "answer", sdp: "a" }; }
  async setLocalDescription() {}
  async setRemoteDescription(d: { type: string }) {
    if (d.type === "offer") this.ontrack?.({ streams: [{ id: "remote" }], track: this.other!.tracks[0] });
    if (d.type === "answer" && fx.pairs) queueMicrotask(() => { const b = this.other!; b.connectionState = "connected"; b.onconnectionstatechange?.(); });
  }
  async addIceCandidate() {}
  close() { this.closed = true; this.connectionState = "closed"; }
}
/** The hidden <audio> element the loopback plays into. */
export class El { srcObject: unknown = null; playing = false; async play() { this.playing = true; } pause() { this.playing = false; } }

// ---- dashboard ------------------------------------------------------------------------------------------------------------------
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** What the server answers for the replies of all chats, here with `on` as the one chat read aloud. */
const repliesState = (on: string | null): RepliesState & { telegram: null } =>
  ({ web: on ? { [on]: { on: true, at: 1, by: "owner" } } : {}, telegram: null, ready: true, why: null });
async function fakeFetch(input: unknown, init?: RequestInit): Promise<Response> {
  const url = String(input);
  fx.fetched.push(url);
  if (url === "/api/session") return json({ token: "tok" });
  if (url === "/api/speech") return json({ listenReady: true, live: { onlyHere: fx.liveHere } });
  if (url === "/api/config") return json({ settings: fx.settings }); // live preview on (the default)
  if (url === "/api/voice/replies") {
    if (init?.method === "PUT") {
      fx.puts.push(JSON.parse(String(init.body)));
      if (fx.putGate) await fx.putGate;
      const put = fx.puts.at(-1) as { managerId: string; on: boolean };
      return fx.putFail ? json({ error: "refused" }, 500) : json({ state: repliesState(put.on ? put.managerId : null) });
    }
    return fx.repliesFail ? json({ error: "down" }, 500) : json({ state: repliesState(fx.repliesOn ? M : null) });
  }
  if (url === "/api/speech/transcribe") { if (fx.transcribeGate) await fx.transcribeGate; return fx.transcribeFail ? json({ ...fx.transcribeFail, notice: null }, 422) : json({ text: fx.transcript }); }
  if (url === "/api/speech/voice") {
    const out = await fx.voice(new Headers(init?.headers).get("Content-Type") ?? "");
    return typeof out === "number" ? json({ error: "down" }, out) : json(out);
  }
  if (url.startsWith("/api/voice/clip/")) return new Response(new Blob(["mp3"]));
  return json({ error: `unexpected ${url}` }, 404);
}

// ---- harness --------------------------------------------------------------------------------------------------------------------
/** Installs the fakes before each test of the calling file and restores the real globals after. */
export function useConversationFakes(): void {
  const saved = { window: g.window, MediaRecorder: g.MediaRecorder, RTCPeerConnection: g.RTCPeerConnection, Audio: g.Audio, fetch: g.fetch, setTimeout: g.setTimeout, clearTimeout: g.clearTimeout, setInterval: g.setInterval, clearInterval: g.clearInterval, nav: Object.getOwnPropertyDescriptor(globalThis, "navigator"), dateNow: Date.now };
  beforeEach(() => {
    Object.assign(fx, { now: 1_000_000, level: QUIET, lift: 1, latency: 0, deviceEars: new Set(), inputs: ["Built-in"], peers: [], pairs: true, streams: [], recs: [], sources: [], contexts: [], puts: [], fetched: [],
      transcript: "hello there", transcribeGate: null, transcribeFail: null, repliesFail: false, repliesOn: false, putFail: false, putGate: null, resumeHangs: false, settings: [...DEFAULT_SETTINGS], liveHere: "waiting", device: "mic-1", voice: NO_PRINT });
    timers = [];
    closeManagersSocket(); // an earlier file's static render leaves it open, and its reconnect would fire on this test's clock
    resetCuePrefs();
    resetBargeIn();
    resetEndOnLeave();
    Object.assign(g, { window: { AudioContext: Ctx, dispatchEvent: () => true }, MediaRecorder: Rec, RTCPeerConnection: Peer, Audio: El, fetch: fakeFetch,
      setTimeout: (fn: () => void, ms?: number) => addTimer(fn, ms, false), clearTimeout: clearTimer,
      setInterval: (fn: () => void, ms?: number) => addTimer(fn, ms, true), clearInterval: clearTimer });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: {
      getUserMedia: async () => { const s = new Stream(); fx.streams.push(s); return s; }, // a new one for each call: asking twice shows
      enumerateDevices: async () => [{ kind: "audiooutput", deviceId: "out", groupId: "g", label: `speaker ${fx.now}` },
        ...fx.inputs.map((label) => ({ kind: "audioinput", deviceId: label, groupId: "g", label }))],
      addEventListener: (_type: "devicechange", fn: () => void) => { fx.deviceEars.add(fn); },
      removeEventListener: (_type: "devicechange", fn: () => void) => { fx.deviceEars.delete(fn); } } } });
    Date.now = () => fx.now;
    resetVoiceBrowser();
    setHeld(null); // its timer runs on this test's clock
    resetSpeechStop(); // no player of an earlier test is stopped, and the host is not called
  });
  afterEach(() => {
    resetVoiceBrowser();
    setHeld(null);
    resetSubtitles(); // a sentence left "playing now" marks a message in a later file, whose DOM cannot measure it
    Date.now = saved.dateNow;
    Object.assign(g, { window: saved.window, MediaRecorder: saved.MediaRecorder, RTCPeerConnection: saved.RTCPeerConnection, Audio: saved.Audio, fetch: saved.fetch, setTimeout: saved.setTimeout, clearTimeout: saved.clearTimeout, setInterval: saved.setInterval, clearInterval: saved.clearInterval });
    if (saved.nav) Object.defineProperty(globalThis, "navigator", saved.nav);
  });
}

/** A conversation for M whose sends, states, notes and countdowns are recorded; `working` is read on every tick. */
export function setup(working: boolean | (() => boolean) = false) {
  const states: ConvState[] = [];
  const notes: (string | null)[] = [];
  const sent: string[] = [];
  const pauses: (number | null)[] = [];
  const c = createConversation({ managerId: M, send: async (t) => { sent.push(t); return true; }, working: typeof working === "function" ? working : () => working,
    onState: (s) => states.push(s), onNote: (n) => notes.push(n), onPause: (n) => pauses.push(n) });
  const state = () => states.at(-1) ?? "off";
  return { c, states, notes, sent, pauses, state };
}
export const clip = (id: string, managerId?: string): VoiceEvent => ({ type: "voice", id, text: "reply", at: 1, ...(managerId === undefined ? {} : { managerId }) });
/** Delivers a clip as the host's live event does; true when the conversation claimed it. */
export function deliver(ev: VoiceEvent): boolean {
  let other = false;
  onVoiceEvent(ev, { visible: true, enqueue: () => { other = true; }, toast: () => { other = true; } });
  return !other;
}
/** Says something: quiet, speech, then the closing silence. */
export async function speak(): Promise<void> {
  fx.level = QUIET; await advance(500);
  fx.level = LOUD; await advance(1000);
  fx.level = QUIET; await advance(CONV.END_SILENCE_MS + 200);
}
/** A page whose key events the test fires, with the app's voice keys listening (voice.keys.ts). Each call returns whether the page kept the
 *  key from typing. A talk that still runs at the end is ended. */
export async function withKeys(fn: (page: { down: (e: object) => boolean; up: (e: object) => boolean; blur: () => void }) => Promise<void>): Promise<void> {
  const on: [string, (e: object) => void][] = [];
  const target = {
    addEventListener: (type: string, f: (e: object) => void) => { on.push([type, f]); },
    removeEventListener: (type: string, f: (e: object) => void) => { const at = on.findIndex(([t, g]) => t === type && g === f); if (at >= 0) on.splice(at, 1); },
  };
  const fire = (type: string, e: object = {}): boolean => {
    const event = { type, key: "", code: "", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, target: null, defaultPrevented: false,
      preventDefault() { event.defaultPrevented = true; }, stopPropagation() {}, ...e };
    for (const [t, f] of [...on]) if (t === type) f(event);
    return event.defaultPrevented;
  };
  const had = { document: g.document, Element: g.Element };
  g.document = { ...target, visibilityState: "visible", activeElement: null, querySelectorAll: () => [] };
  g.Element = class {};
  Object.assign(g.window as object, target);
  const stop = listenVoice();
  try { await fn({ down: (e) => fire("keydown", e), up: (e) => fire("keyup", e), blur: () => void fire("blur") }); }
  finally { stopConversation(); await advance(0); stop(); Object.assign(g, had); }
}
/** Records every tone the conversation's context plays (start time and pitch); `restore()` takes the oscillator away again. */
export function recordTones() {
  const at: number[] = [];
  const hz: number[] = [];
  const param = { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} };
  Object.assign(Ctx.prototype, { currentTime: 0, createGain: () => ({ gain: param, connect() {} }),
    createOscillator: () => { const f = { ...param }; return { frequency: f, connect() {}, start: () => { at.push(fx.now); hz.push(f.value); }, stop() {} }; } });
  const restore = () => { for (const k of ["currentTime", "createGain", "createOscillator"]) delete (Ctx.prototype as unknown as Record<string, unknown>)[k]; };
  return { at, hz, restore };
}
/** What records now: one recorder in his turn or over a reply, none when nobody listens though the microphone is open. */
export const recording = (): Rec[] => fx.recs.filter((r) => r.state === "recording");
/** The browser says that the devices changed: a microphone was added, unless `inputs` says which ones there are now. */
export const devicesChange = (inputs: string[] = [...fx.inputs, "Headset"]): void => { fx.inputs = inputs; for (const fn of [...fx.deviceEars]) fn(); };
export const allReleased =() => fx.streams.every((s) => s.tracks.every((t) => t.stopped));
/** The mic that is open now (the last one granted, not yet released); null when none is. */
export const openMic = (): Stream | null => { const s = fx.streams.at(-1); return s && !s.tracks[0]!.stopped ? s : null; };

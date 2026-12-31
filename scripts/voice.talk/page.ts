// One page of the dashboard in a real Chrome, driven through CDP. A small script runs in the page before the app's own: it tells
// when a turn begins, what was heard and sent, what the held line shows and what the reply does. It changes nothing but one thing:
// it is the microphone. Every request for one gets a stream of its own with the same running sound: the room, and what is laid into it.
import type { PageEvent } from "./judge.ts";
import { RATE, wavOf } from "./sounds.ts";

const CALL_MS = 15_000;
/** Each request for a microphone is answered after this long, as Chrome's own took (the median of 270 openings). */
const OPEN_MS = 330;
const HELD_LABEL = "Terdengar, tidak dikirim", BAR_LABEL = "Subtitel";
const START = 'button[aria-label="Percakapan"]', END = 'button[aria-label="Akhiri percakapan"]';

/** What is told of an answer of the speech engine; `j` is null when it could not be read. Runs in the page too. */
export function speechEvent(path: string, j: Record<string, unknown> | null): Record<string, unknown> | null {
  if (path === "/api/speech/voice") return { ev: "print", ok: Array.isArray(j?.print) && j.print.length > 0 };
  return j && { ev: "words", by: "clip", text: String(j.text ?? ""), error: j.error ?? null };
}

/**
 * Tells when a turn begins, and whether it is one over the reply: the same for a page that opens a microphone for each turn and for one
 * that keeps it. Each turn has a new recorder, so its start is the begin. The reply tells the rest: a clip of it sounds, is on its way,
 * or begins right after the recorder. Runs in the page too.
 */
export function turnTeller(tell: (e: { t: number; ev: "mic"; id: number; over: boolean }) => void, now: () => number, later: (work: () => void, ms: number) => void) {
  /** A clip that is ready begins this soon after the recorder for talking over it. */
  const SOON_MS = 150;
  /** A clip that is stopped this long before its end was cut short. */
  const CUT_MS = 50;
  const dictation = new WeakSet<object>();
  const sounding = new Map<number, number>(); // a clip and when it ends
  const due = new Set<string>(); // clips the page asked for that did not sound yet
  let turns = 0;
  let stopped: object | null = null;
  let open: { t: number; id: number } | null = null; // not known yet whether it is over a reply
  const decide = (over: boolean) => {
    if (open) tell({ t: open.t, ev: "mic", id: open.id, over });
    open = null;
  };
  return {
    /** This stream is for dictation, not for the conversation. */
    dictates: (stream: object) => void dictation.add(stream),
    recorderStops(stream: object) {
      stopped = stream;
      queueMicrotask(() => { stopped = null; });
    },
    recorderStarts(stream: object) {
      if (dictation.has(stream) || stream === stopped) return; // stopped and started in one go: the same turn, with a fresh recording
      decide(false);
      const mine = (open = { t: now(), id: ++turns });
      if (sounding.size || due.size) decide(true);
      else later(() => { if (open === mine) decide(false); }, SOON_MS);
    },
    clipAsked: (id: string) => void due.add(id),
    clipLost: (id: string) => void due.delete(id),
    clipBegins(clip: number, id: string, ms: number) {
      due.delete(id);
      sounding.set(clip, now() + ms);
      decide(true);
    },
    clipEnds(clip: number) {
      const end = sounding.get(clip);
      sounding.delete(clip);
      if (end !== undefined && now() < end - CUT_MS) due.clear(); // what was fetched ahead may never sound now
    },
    /** A message went out: what was to be said before it is not said any more. */
    posted: () => due.clear(),
  };
}

/** Whether what `node` reads comes from one of `sources`, through whatever lies between; `inputs`: what is connected to each node. Runs in the page too. */
export function reads(node: object, sources: { has(n: object): boolean }, inputs: { get(n: object): Iterable<object> | undefined }): boolean {
  const seen = new Set<object>([node]);
  for (const n of seen) {
    if (sources.has(n)) return true;
    for (const i of inputs.get(n) ?? []) seen.add(i);
  }
  return false;
}

/** Runs in the page: it must not use anything from outside. */
function hook(heldLabel: string, endSelector: string, companion: string, barLabel: string, headerEnd: string, rate: number, openMs: number, eventOf: typeof speechEvent, turnsOf: typeof turnTeller, comesFrom: typeof reads): void {
  const w = window as unknown as Record<string, unknown> & { talkEvent(s: string): void };
  if (w.talkPlay) return;
  const tell = (e: Record<string, unknown>) => w.talkEvent(JSON.stringify({ t: Date.now(), ...e }));
  const turns = turnsOf(tell, Date.now, (work, ms) => void setTimeout(work, ms));
  try {
    localStorage.setItem("cm-theme", "dark");
    localStorage.setItem("cm-lang", "id");
    localStorage.setItem("cm.voice.companion", companion);
    localStorage.setItem("cm.voice.companion.v2", "1");
  } catch { return; } // about:blank has no storage and no app
  // The microphone.
  const streams: MediaStream[] = [];
  const sounds: AudioBuffer[] = [];
  let room: { ctx: AudioContext; all: GainNode } | null = null, mics = 0;
  const into = (from: AudioNode, to: AudioNode) => void connect.call(from, to); // not one of the page's own connections
  /** Takes a WAV and returns its number; the first one is the room itself and sounds from now on, again and again. */
  w.talkSound = async (wav: string): Promise<number> => {
    if (!room) {
      const ctx = new AudioContext({ sampleRate: rate });
      room = { ctx, all: new GainNode(ctx) };
      await ctx.resume();
    }
    const n = sounds.push(await decode.call(room.ctx, Uint8Array.from(atob(wav), (c) => c.charCodeAt(0)).buffer)) - 1;
    if (n === 0) {
      const noise = new AudioBufferSourceNode(room.ctx, { buffer: sounds[0], loop: true });
      into(noise, room.all);
      start.call(noise);
    }
    return n;
  };
  /** Sound `n` begins at `at`, the time of day. Returns how many ms too late that is; what should have sounded by then is left out. */
  w.talkPlay = (n: number, at: number, gain: number): number => {
    if (!room) throw new Error("the microphone has no sound yet");
    const node = new AudioBufferSourceNode(room.ctx, { buffer: sounds[n] }), loud = new GainNode(room.ctx, { gain });
    into(node, loud);
    into(loud, room.all);
    const wait = (at - Date.now()) / 1000;
    start.call(node, room.ctx.currentTime + Math.max(0, wait), Math.max(0, -wait));
    return Math.max(0, -wait * 1000);
  };
  const devices = navigator.mediaDevices;
  const open = devices.getUserMedia.bind(devices);
  devices.getUserMedia = async (c) => {
    if (!c?.audio) return open(c);
    const id = ++mics, asked = typeof c.audio === "object" ? c.audio : {};
    await new Promise((r) => setTimeout(r, openMs));
    if (!room) throw new Error("the microphone has no sound yet");
    const mouth = new MediaStreamAudioDestinationNode(room.ctx, { channelCount: 1, channelCountMode: "explicit" });
    into(room.all, mouth);
    const s = mouth.stream, track = s.getAudioTracks()[0]!;
    // One and the same device each time: the page forgets his voice when he takes another microphone.
    track.getSettings = () => ({ deviceId: "default", groupId: "talk", sampleRate: rate, channelCount: 1, echoCancellation: asked.echoCancellation !== false, noiseSuppression: asked.noiseSuppression !== false, autoGainControl: asked.autoGainControl !== false });
    if (c.audio === true) turns.dictates(s);
    streams.push(s);
    tell({ ev: "open", id });
    return s;
  };
  // The level the page's own detector reads, also behind nodes that change the sound.
  const sources = new WeakSet<object>(), inputs = new WeakMap<object, Set<object>>();
  const source = AudioContext.prototype.createMediaStreamSource;
  AudioContext.prototype.createMediaStreamSource = function (s) { const n = source.call(this, s); sources.add(n); return n; };
  const connect = AudioNode.prototype.connect as (...a: unknown[]) => AudioNode;
  AudioNode.prototype.connect = function (this: AudioNode, ...a: unknown[]) {
    if (a[0] instanceof AudioNode) inputs.set(a[0], (inputs.get(a[0]) ?? new Set()).add(this));
    return connect.apply(this, a);
  } as AudioNode["connect"];
  const read = AnalyserNode.prototype.getFloatTimeDomainData;
  let top = 0, since = 0;
  AnalyserNode.prototype.getFloatTimeDomainData = function (b) {
    read.call(this, b);
    if (!comesFrom(this, sources, inputs)) return;
    top = Math.max(top, Math.sqrt(b.reduce((s, y) => s + y * y, 0) / b.length));
    if (Date.now() - since < 250) return;
    tell({ ev: "level", rms: Math.round(top * 10_000) / 10_000 });
    since = Date.now();
    top = 0;
  };
  // What the speech detector makes of each piece of sound. The app imports the same module by the same address.
  type Session = { run(...a: unknown[]): Promise<{ output?: { data: ArrayLike<number> } }> };
  type Ort = { InferenceSession: { create(...a: unknown[]): Promise<Session> } };
  void import(`${location.origin}/assets/vad/ort.wasm.bundle.min.mjs`).then((ort: Ort) => {
    const create = ort.InferenceSession.create.bind(ort.InferenceSession);
    ort.InferenceSession.create = async (...a) => {
      const s = await create(...a);
      const run = s.run.bind(s);
      s.run = async (...b) => { const out = await run(...b); tell({ ev: "voice", p: Number(out.output?.data[0] ?? 0) }); return out; };
      return s;
    };
  }).catch((err: unknown) => console.error("the speech detector is not watched", err));
  const record = MediaRecorder.prototype.start, done = MediaRecorder.prototype.stop;
  const since2 = new WeakMap<MediaRecorder, number>();
  MediaRecorder.prototype.start = function (ms?: number) { since2.set(this, Date.now()); record.call(this, ms); turns.recorderStarts(this.stream); };
  MediaRecorder.prototype.stop = function () { tell({ ev: "clipMade", ms: Date.now() - (since2.get(this) ?? Date.now()) }); done.call(this); turns.recorderStops(this.stream); };
  // The reply: only clips that were fetched, not the tones.
  const clips = new WeakMap<object, number>();
  const says = new Map<string, string>(); // the id of a clip and its words, as the server gives them
  const wordsOf = new WeakMap<object, string>(); // the same for its bytes, and then for its sound
  const idOf = new WeakMap<object, string>(); // and its id
  const over = (clip: number) => { turns.clipEnds(clip); tell({ ev: "clipOver", clip }); };
  let made = 0;
  const decode = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = async function (b: ArrayBuffer) {
    const text = wordsOf.get(b) ?? "", id = idOf.get(b) ?? "";
    const a = await decode.call(this, b).catch((err: unknown) => { turns.clipLost(id); throw err; });
    clips.set(a, ++made);
    wordsOf.set(a, text);
    idOf.set(a, id);
    return a;
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when, from) {
    const clip = this.buffer ? clips.get(this.buffer) : undefined;
    if (clip) {
      clips.set(this, clip);
      tell({ ev: "clip", clip, from: from ?? 0, seconds: this.buffer!.duration, text: wordsOf.get(this.buffer!) ?? "" });
      turns.clipBegins(clip, idOf.get(this.buffer!) ?? "", (this.buffer!.duration - (from ?? 0)) * 1000);
      this.addEventListener("ended", () => over(clip));
    }
    return start.call(this, when, from);
  };
  const stop = AudioScheduledSourceNode.prototype.stop;
  AudioScheduledSourceNode.prototype.stop = function (when) {
    const clip = clips.get(this);
    if (clip) over(clip);
    return stop.call(this, when);
  };
  const value = Object.getOwnPropertyDescriptor(AudioParam.prototype, "value")!;
  let low = false;
  Object.defineProperty(AudioParam.prototype, "value", { ...value, set(this: AudioParam, v: number) {
    if (v === 0.2 || (v === 1 && low)) { low = v !== 1; tell({ ev: "volume", low }); }
    value.set!.call(this, v);
  } });
  // What was written down, asked and sent.
  const ask = window.fetch.bind(window);
  window.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
    const post = (init?.method ?? "GET") === "POST";
    const body = typeof init?.body === "string" ? init.body : "";
    if (post && /^\/api\/managers\/[^/]+\/messages$/.test(path)) { turns.posted(); tell({ ev: "post", text: String((JSON.parse(body) as { text?: string }).text ?? "") }); }
    const asked = Date.now();
    const clip = /^\/api\/voice\/clip\/([^/]+)$/.exec(path)?.[1];
    if (clip) turns.clipAsked(clip);
    const res = await ask(input, init).catch((err: unknown) => { if (clip) turns.clipLost(clip); throw err; });
    if (clip && !res.ok) turns.clipLost(clip);
    if (clip) {
      const blob = res.blob.bind(res);
      res.blob = async () => {
        const b = await blob(), bytes = b.arrayBuffer.bind(b);
        b.arrayBuffer = async () => { const x = await bytes(); wordsOf.set(x, says.get(decodeURIComponent(clip)) ?? ""); idOf.set(x, clip); return x; };
        return b;
      };
    }
    if (post && (path === "/api/quick" || path.startsWith("/api/speech/"))) {
      const call = path === "/api/quick" ? (JSON.parse(body) as { do?: string; text?: string }) : null;
      void res.clone().json().catch(() => null).then((j: Record<string, unknown> | null) => {
        const e = !call ? eventOf(path, j) : j && { ev: "judge", do: call.do, text: call.text ?? "", kind: String(j.kind ?? j.error ?? res.status), late: j.late === true, ms: Date.now() - asked };
        if (e) tell(e);
      });
    }
    return res;
  }, { preconnect: () => undefined }) as typeof window.fetch;
  const Wire = window.WebSocket;
  window.WebSocket = class extends Wire {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      const live = String(url).includes("/api/speech/live");
      this.addEventListener("message", (e: MessageEvent) => {
        if (typeof e.data !== "string" || (!live && !e.data.includes('"voice"'))) return;
        const f = JSON.parse(e.data) as { type: string; id?: string; text?: string };
        if (!live) { if (f.type === "voice" && f.id) says.set(f.id, f.text ?? ""); return; }
        if (f.type === "words" || f.type === "delta" || f.type === "final") tell({ ev: "words", by: f.type === "final" ? "final" : "live", text: f.text ?? "", error: null });
      });
    }
  };
  // What stands on the screen.
  let held: string | null = null, state: string | null = null, listening: boolean | null = null;
  let subtitle: string | null | undefined, header: string | null | undefined;
  /** The nearest words around a button in the header, without its own. Only what is seen (innerText): words may also stand there unseen, to hold the width. */
  const besideOf = (button: Element): string => {
    for (let e = button.parentElement; e && e.tagName !== "HEADER"; e = e.parentElement) {
      const text = [...e.childNodes].filter((n) => !n.contains(button)).map((n) => (n instanceof HTMLElement ? n.innerText : n instanceof Text ? n.data : "")).join(" ").trim();
      if (text && !text.startsWith(button.getAttribute("aria-label")!)) return text; // its tooltip (name, then its key), which may be open under the pointer
    }
    return "";
  };
  setInterval(() => {
    const rows = [...document.querySelectorAll(`[aria-label="${heldLabel}"]:not([inert])`)].filter((e) => e.checkVisibility());
    const text = rows[0]?.querySelector("p")?.textContent ?? null;
    const places = rows.map((e) => (e.matches("[data-held-row]") ? "row" : e.closest("[data-balloon]") ? "balloon" : "notice"));
    if (`${text}${places}` !== held) {
      held = `${text}${places}`;
      tell({ ev: "held", text, places, send: rows.some((e) => [...e.querySelectorAll("button")].some((b) => b.textContent === "Kirim")) });
    }
    const now = document.querySelector(endSelector) ? "on" : "off";
    if (now !== state) tell({ ev: "state", text: (state = now) });
    const bar = document.querySelector(`[role="region"][aria-label="${barLabel}"]`);
    const says = bar?.checkVisibility() ? (bar.textContent ?? "") : null;
    if (says !== subtitle) tell({ ev: "subtitle", text: (subtitle = says) });
    const end = document.querySelector(headerEnd);
    const beside = end?.checkVisibility() ? besideOf(end) : null;
    if (beside !== header) tell({ ev: "header", text: (header = beside) });
    const live = streams.some((s) => s.getTracks().some((x) => x.readyState === "live"));
    if (live !== listening) tell({ ev: "listening", on: (listening = live) });
  }, 25);
}

interface Answer { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message: string } }

export interface TalkPage {
  /** Presses what `selector` finds, `times` times, as a mouse does; `name` is what must be written on it. Fails when something else lies over it. */
  press(selector: string, times?: number, name?: string): Promise<void>;
  waitFor(selector: string, ms: number): Promise<void>;
  /** Gives the microphone a sound and returns its number; the first one is the room, which sounds from then on. */
  load(samples: Float32Array): Promise<number>;
  /** Sound `n` begins at `at` for every microphone that is open then, `gain` times as loud; returns how many ms too late it was laid. */
  play(n: number, at: number, gain: number): Promise<number>;
  /** To another page, where no chat is on screen. */
  goElsewhere(): Promise<void>;
  picture(path: string, width: number, height: number): Promise<void>;
  close(): Promise<void>;
}
export const SELECTORS = {
  start: START, end: END, send: `section[aria-label="${HELD_LABEL}"]:not([inert]) button`,
  /** Beside the start button. It is drawn a moment later and moves that one to the left, off its first place. */
  replies: 'button[aria-pressed][aria-label^="Balasan suara"]',
  /** Jeda, then Lanjutkan, in the bar over the message box; the companion has a Jeda too, which pauses the listening. */
  pause: `[role="region"][aria-label="${BAR_LABEL}"] button[aria-keyshortcuts="Alt+Shift+P"]`,
  /** End of a running talk in the bar at the top of every page. */
  headerEnd: 'header.sticky button:is([aria-label="Akhiri percakapan"], [aria-label="End conversation"])',
} as const;
/** What lies over a button may move away in this time, and the button itself may come to a stand. */
const FREE_MS = 2_000;
const LOOK_MS = 50;
interface Place { x: number; y: number; name: string; free: boolean }
/** Where `find` sees the button, once nothing lies over it and it stood still between two looks: a press on its old place hits its neighbour. */
export async function placeOf(selector: string, find: () => Promise<Place | null>, sleep: (ms: number) => Promise<void> = Bun.sleep): Promise<Place> {
  let was: Place | null = null, it = await find();
  const still = () => !!was && !!it && was.x === it.x && was.y === it.y;
  for (let ms = 0; it && !(it.free && still()) && ms < FREE_MS; ms += LOOK_MS) {
    await sleep(LOOK_MS);
    was = it;
    it = await find();
  }
  if (!it) throw new Error(`there is no ${selector} to press`);
  if (!it.free) throw new Error(`something lies over ${selector}`);
  if (!still()) throw new Error(`${selector} does not stand still`);
  return it;
}
const WIDE = { width: 1440, height: 900 };
const PHONE_MAX = 640;

export interface PageOptions { port: number; url: string; companion: "on" | "min" | "off"; on(e: PageEvent): void; say(line: string): void }

export async function openPage(o: PageOptions): Promise<TalkPage> {
  const { port, url, on, say } = o;
  const made = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
  if (!made.ok) throw new Error(`Chrome made no page: ${made.status}`);
  const target = (await made.json()) as { id: string; webSocketDebuggerUrl: string };
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const waits = new Map<number, { done(a: Answer): void }>();
  let last = 0;
  ws.onmessage = (m) => {
    const a = JSON.parse(String(m.data)) as Answer;
    if (a.id !== undefined) return waits.get(a.id)?.done(a);
    if (a.method === "Runtime.bindingCalled") on(JSON.parse(String(a.params!.payload)) as PageEvent);
    else if (a.method === "Runtime.exceptionThrown") say(`page: ${JSON.stringify(a.params).slice(0, 300)}`);
  };
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("the page took no connection")); });
  const call = (method: string, params: object = {}): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
    const id = ++last;
    const timer = setTimeout(() => { waits.delete(id); reject(new Error(`${method} got no answer in ${CALL_MS / 1000} s`)); }, CALL_MS);
    waits.set(id, { done(a) { clearTimeout(timer); waits.delete(id); if (a.error) reject(new Error(`${method}: ${a.error.message}`)); else resolve(a.result ?? {}); } });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async <T>(expression: string): Promise<T> => {
    const r = (await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })) as { result: { value: T }; exceptionDetails?: { text: string } };
    if (r.exceptionDetails) throw new Error(`the page could not run ${expression.slice(0, 80)}: ${r.exceptionDetails.text}`);
    return r.result.value;
  };
  const size = (width: number, height: number) => call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: width < PHONE_MAX ? 2 : 1, mobile: width < PHONE_MAX });
  await call("Page.enable");
  await call("Runtime.enable");
  await call("Runtime.addBinding", { name: "talkEvent" });
  await call("Page.addScriptToEvaluateOnNewDocument", { source: `(${hook.toString()})(${[HELD_LABEL, END, o.companion, BAR_LABEL, SELECTORS.headerEnd, RATE, OPEN_MS].map((s) => JSON.stringify(s)).join(", ")}, ${[speechEvent, turnTeller, reads].join(", ")});` });
  await size(WIDE.width, WIDE.height);
  await call("Page.navigate", { url });

  return {
    async waitFor(selector, ms) {
      const until = Date.now() + ms;
      while (!(await evaluate<boolean>(`!!document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`))) {
        if (Date.now() > until) throw new Error(`the page shows no ${selector} after ${ms / 1000} s`);
        await Bun.sleep(100);
      }
    },
    async press(selector, times = 1, name) {
      const it = await placeOf(selector, () => evaluate<Place | null>(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2; return { x, y, name: e.textContent.trim(), free: e.contains(document.elementFromPoint(x, y)) }; })()`));
      if (name && it.name !== name) throw new Error(`${selector} says "${it.name}", not "${name}"`);
      const at = { x: it.x, y: it.y };
      for (let i = 0; i < times; i++) for (const type of ["mousePressed", "mouseReleased"]) await call("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: i + 1 });
    },
    load: (samples) => evaluate(`window.talkSound("${Buffer.from(wavOf(samples)).toString("base64")}")`),
    play: (n, at, gain) => evaluate(`window.talkPlay(${n}, ${at}, ${gain})`),
    goElsewhere: () => evaluate(`void (location.hash = "#/tasks")`),
    async picture(path, width, height) {
      await size(width, height);
      await Bun.sleep(1_500); // the companion looks for a free place only once a second; before that it lies over buttons
      const { data } = (await call("Page.captureScreenshot", { format: "png" })) as { data: string };
      await Bun.write(path, Buffer.from(data, "base64"));
      await size(WIDE.width, WIDE.height);
    },
    async close() {
      ws.close();
      await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`);
    },
  };
}

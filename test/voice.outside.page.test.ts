import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { TalkButton, useTalk } from "../src/web/components/mic.button.tsx";
import { SpeechControls } from "../src/web/components/speech.controls.tsx";
import { VoiceButton } from "../src/web/components/voice.button.tsx";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { bindConversation, getAppConversation, isRunning, resetAppConversation, startConversation, stopConversation } from "../src/web/lib/conversation.app.ts";
import { MIC_MAX_MS, MIC_SAY, TRANSCRIBE_PATH } from "../src/web/lib/mic.record.ts";
import { resetListenCheck } from "../src/web/lib/speech.client.ts";
import { resetSpeechStop } from "../src/web/lib/voice.stop.ts";
import { listenOutside } from "../src/web/lib/voice.outside.ts";
import { HOLD_MS, listenVoice, offerVoice, voiceTaker } from "../src/web/lib/voice.keys.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

// The voice keys while another app is in front: from the server's frame to the text and the answer. The real page code runs; the
// microphone, the recorder, the server and what the browser says about the page are the test's.

const g = globalThis as unknown as Record<string, unknown>;
type Fn = (e: object) => void;
const listeners: [string, Fn][] = [];
let restoreDom = () => {};
let skipped = 0; // ms the clock was put forward
let live = 0; // microphones open now
let asked = 0, recordings = 0, uploads = 0;
let texts: string[] = [];
let permission: () => Promise<{ state: string }>;
let focus = true;
let clicked = true;
let repliesOn = false, repliesReady = true;
const roots: Root[] = [];
let stops: (() => void)[] = [];

const FAKED = ["fetch", "MediaRecorder", "AudioContext", "Element", "WebSocket"] as const;
const real = FAKED.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
const NAV = ["mediaDevices", "permissions", "userActivation"] as const;
const realNav = NAV.map((k) => [k, Object.getOwnPropertyDescriptor(navigator, k)] as const);
const realNow = Date.now;
const proto = Object.getPrototypeOf(tinyBox()) as Record<string, unknown>;
const realClosest = proto.closest;

class Recorder {
  static isTypeSupported = () => true;
  state = "inactive"; mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() { this.state = "recording"; recordings++; }
  stop() { this.state = "inactive"; queueMicrotask(() => { this.ondataavailable?.({ data: new Blob([new Uint8Array([1])]) }); this.onstop?.(); }); }
}
/** Never runs, as when the browser holds it back: a clip then goes whole. */
class Context {
  state = "suspended"; sampleRate = 48_000; destination = {};
  async resume() {}
  createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData() {}, connect() {}, disconnect() {} }; }
  createMediaStreamSource() { return { context: this, connect() {}, disconnect() {} }; }
  async close() {}
}

beforeAll(() => {
  const old = installTinyDom();
  const doc = document as unknown as Record<string, unknown>;
  const win = window as unknown as Record<string, unknown>;
  const { querySelectorAll, visibilityState, hasFocus } = doc;
  const { addEventListener: add, removeEventListener: remove, AudioContext: winAudio } = win;
  win.addEventListener = (type: string, fn: Fn) => { listeners.push([type, fn]); };
  win.removeEventListener = (type: string, fn: Fn) => { const at = listeners.findIndex(([t, f]) => t === type && f === fn); if (at >= 0) listeners.splice(at, 1); };
  win.AudioContext = Context;
  restoreDom = () => { Object.assign(win, { addEventListener: add, removeEventListener: remove, AudioContext: winAudio }); Object.assign(doc, { querySelectorAll, visibilityState, hasFocus }); old(); };
  doc.querySelectorAll = () => [];
  doc.hasFocus = () => focus;
  Object.defineProperty(proto, "parentElement", { configurable: true, get(this: Element) { return this.parentNode; } });
  Object.defineProperty(proto, "disabled", { configurable: true, get(this: Element) { return this.hasAttribute("disabled"); } });
  proto.closest = function (this: Element, s: string) {
    for (let x: Element | null = this; x; x = x.parentElement) {
      if (s.split(",").some((one) => { const attr = /^\s*\[([\w-]+)/.exec(one); return attr ? x!.hasAttribute(attr[1]!) : x!.tagName === one.trim().toUpperCase(); })) return x;
    }
    return null;
  };
  Object.assign(g, {
    Element: proto.constructor, MediaRecorder: Recorder, AudioContext: Context,
    fetch: (async (input: string, init?: RequestInit) => {
      const path = String(input).split("?")[0]!;
      if (path === "/api/session") return Response.json({ write: true, token: "t" }); // test-only token
      if (path === "/api/config") return Response.json({ settings: [] });
      if (path === "/api/speech") return Response.json({ listenReady: true, speakReady: true });
      if (path === TRANSCRIBE_PATH) { uploads++; return Response.json({ text: "halo", notice: null }); }
      if (path === "/api/voice/replies") {
        if (init?.method === "PUT") repliesOn = (JSON.parse(String(init.body)) as { on: boolean }).on;
        return Response.json({ state: { web: { "m-1": { on: repliesOn } }, telegram: null, ready: repliesReady, why: null } });
      }
      return Response.json({});
    }) as unknown as typeof fetch,
  });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => {
    asked++; live++;
    let on = true;
    return { getTracks: () => [{ stop: () => { if (on) { on = false; live--; } } }], getAudioTracks: () => [] };
  } } });
  Object.defineProperty(navigator, "permissions", { configurable: true, value: { query: () => permission() } });
  Object.defineProperty(navigator, "userActivation", { configurable: true, get: () => ({ hasBeenActive: clicked }) });
  Date.now = () => realNow() + skipped;
});
beforeEach(() => {
  [live, asked, recordings, uploads, texts, focus, clicked, repliesOn, repliesReady] = [0, 0, 0, 0, [], true, true, false, true];
  permission = async () => ({ state: "granted" });
  Object.assign(document, { visibilityState: "visible" });
  resetSession(); resetListenCheck(); resetSpeechStop(); resetAppConversation();
  stops = [listenVoice()];
});
afterEach(async () => {
  resetAppConversation();
  await settle();
  const open = live;
  flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
  for (const stop of stops) stop();
  closeManagersSocket();
  setCurrentLang("en");
  expect(open).toBe(0); // no test may end with a microphone on
  expect(voiceTaker()).toBeNull();
});
afterAll(async () => {
  await Bun.sleep(20); // React still looks at the window after its last draw
  Date.now = realNow;
  for (const [k, d] of real) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
  for (const [k, d] of realNav) { if (d) Object.defineProperty(navigator, k, d); else delete (navigator as unknown as Record<string, unknown>)[k]; }
  proto.closest = realClosest;
  delete proto.disabled;
  delete proto.parentElement;
  resetSession(); resetListenCheck();
  restoreDom();
});

const wait = (ms: number) => { skipped += ms; };
async function until(ok: () => boolean, what: string): Promise<void> {
  for (const end = realNow() + 3_000; !ok(); await Bun.sleep(5)) if (realNow() > end) throw new Error(`never came: ${what}`);
}
const settle = () => Bun.sleep(30);
/** Longer than one look at what runs. */
const look = () => Bun.sleep(1_100);

/** The server's side of the socket: what it sends, and the answers it gets. */
function server() {
  const on = new Map<string, Fn>();
  const answers: { press: string; state: string; say?: string }[] = [];
  const stop = listenOutside({
    on: (event, cb) => { on.set(event, cb); return () => void on.delete(event); },
    sendVoice: (f) => { const { type, ...rest } = f as { type: string; press: string; state: string; say?: string }; expect(type).toBe("vkeyed"); answers.push(rest); return true; },
  });
  stops.push(stop);
  const send = (event: string, frame: object) => on.get(event)?.(frame);
  let n = 0;
  const key = (action: string, down: boolean, press = `p${n}`, lost = false) => send("vkey", { type: "vkey", press, action, down, ...(lost ? { lost } : {}) });
  return {
    answers, send, key,
    down: (action = "dictate") => { n++; key(action, true); },
    up: (action = "dictate") => key(action, false),
    tap: (action = "dictate") => { n++; key(action, true); key(action, false); },
    lost: (action = "dictate") => key(action, false, `p${n}`, true),
    beat: () => send("vbeat", { type: "vbeat", press: `p${n}` }),
    got: async (count: number) => { await until(() => answers.length >= count, `answer ${count}`); await settle(); return answers.map((a) => [a.state, a.say]); },
    last: () => [answers.at(-1)?.state, answers.at(-1)?.say],
  };
}

function draw(node: ReactNode): HTMLElement {
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  flushSync(() => root.render(node));
  return box;
}
function Composer() {
  const talk = useTalk({ onText: (t) => texts.push(t) }, false, { managerId: "m-1" }); // a chat that takes messages
  return createElement("div", { "data-composer-stack": "" }, createElement(TalkButton, { talk }));
}
const composer = () => draw(createElement(Composer));
const reads = (box: HTMLElement) => /aria-label="(Talk|Cancel|Stop and write it down|Writing it down…)"/.exec(markupOf(box))?.[1];
const records = (box: HTMLElement) => until(() => reads(box) === "Stop and write it down", "the recording");
const written = async (box: HTMLElement) => { await until(() => texts.length > 0 && reads(box) === "Talk", "the text"); await settle(); };

const WRITING = "Writing it in the dashboard's message box";

test("tap, then tap: on, then off with where the words go; one upload", async () => {
  const box = composer();
  const s = server();
  s.tap();
  await records(box);
  expect(await s.got(1)).toEqual([["on", "Dictating"]]);
  wait(900); // long enough to hold words
  s.tap();
  await written(box);
  await look();
  expect(await s.got(2)).toEqual([["on", "Dictating"], ["off", WRITING]]);
  expect([s.answers.map((a) => a.press), texts, uploads, recordings]).toEqual([["p1", "p2"], ["halo"], 1, 1]);
});

test("held a second, then let go: off; one upload", async () => {
  const box = composer();
  const s = server();
  s.down();
  await records(box);
  wait(HOLD_MS + 600);
  s.up();
  await written(box);
  expect(await s.got(2)).toEqual([["on", "Dictating"], ["off", WRITING]]);
  expect([uploads, recordings]).toEqual([1, 1]);
});

test("down and up before the permission answer: it starts as a tap", async () => {
  const answer = Promise.withResolvers<{ state: string }>();
  permission = () => answer.promise;
  const box = composer();
  const s = server();
  s.tap();
  await settle();
  wait(2_000);
  expect([asked, s.answers]).toEqual([0, []]);
  answer.resolve({ state: "granted" });
  await records(box);
  expect(await s.got(1)).toEqual([["on", "Dictating"]]);
  wait(900);
  s.tap();
  await written(box);
});

test.each([["tapped", 150, true], ["held", 700, false]])("%s while the permission is still read: the time between the frames decides", async (_how, held, goesOn) => {
  const answer = Promise.withResolvers<{ state: string }>();
  permission = () => answer.promise;
  const box = composer();
  const s = server();
  s.down();
  await settle();
  wait(held);
  s.up();
  wait(900);
  answer.resolve({ state: "granted" });
  await s.got(1);
  await look();
  expect([reads(box) === "Stop and write it down", live]).toEqual(goesOn ? [true, 1] : [false, 0]);
  if (!goesOn) return;
  wait(900);
  s.tap();
  await written(box);
});

test.each(["denied", "prompt"])("permission %s: blocked, the microphone is not asked, and the up says nothing more", async (state) => {
  permission = async () => ({ state });
  composer();
  const s = server();
  s.tap();
  await settle();
  s.tap("conversation");
  const blocked = ["blocked", "Microphone not allowed. Click to open the dashboard"];
  expect(await s.got(2)).toEqual([blocked, blocked]);
  expect([asked, isRunning()]).toEqual([0, false]);
});

test("a browser that can't say: only the page in front goes on; a conversation also needs a clicked page", async () => {
  permission = async () => { throw new TypeError("no such permission"); };
  const box = composer();
  const s = server();
  focus = false;
  s.tap();
  const click = ["blocked", "Click the dashboard once, then press again"];
  expect(await s.got(1)).toEqual([click]);
  focus = true;
  clicked = false;
  s.tap("conversation");
  expect((await s.got(2))[1]).toEqual(click);
  expect([asked, isRunning()]).toEqual([0, false]);
  s.tap(); // dictation needs no click
  await records(box);
  wait(900);
  s.tap();
  await written(box);
});

test("the dictate key during a conversation is for the manager; the state stays on", async () => {
  bindConversation("m-1");
  composer();
  const s = server();
  s.down("conversation");
  expect(await s.got(1)).toEqual([["on", "Conversation"]]);
  s.down();
  wait(HOLD_MS + 100);
  s.up();
  expect(await s.got(2)).toEqual([["on", "Conversation"], ["on", "Conversation"]]);
  s.down("conversation");
  expect((await s.got(3))[2]).toEqual(["paused", "Conversation paused"]);
  expect(getAppConversation().state).toBe("paused");
  s.down("endConversation");
  expect((await s.got(4))[3]).toEqual(["off", "Conversation ended"]);
  expect(isRunning()).toBe(false);
});

test("the end key with nothing running: off, nothing to say", async () => {
  composer();
  const s = server();
  s.down("endConversation");
  expect(await s.got(1)).toEqual([["off", undefined]]);
});

test("begun by a click in the page, a conversation needs no beats", async () => {
  startConversation("m-1");
  composer();
  const s = server();
  s.down(); // touches it
  s.up();
  Object.assign(document, { visibilityState: "hidden" });
  wait(7_000);
  await look();
  expect(isRunning()).toBe(true);
});

test("begun from outside and no beats: it ends on a hidden page, and goes on on the page in front", async () => {
  bindConversation("m-1");
  composer();
  const s = server();
  s.down("conversation");
  await s.got(1);
  wait(7_000);
  await look();
  expect(isRunning()).toBe(true); // visible, with focus
  s.beat();
  Object.assign(document, { visibilityState: "hidden" });
  wait(5_000);
  await look();
  expect(isRunning()).toBe(true); // the beat still counts
  wait(2_000);
  await look();
  expect([isRunning(), s.last()]).toEqual([false, ["off", "Conversation ended"]]);
});

test("a dictation from outside that loses its beats is written down, not dropped", async () => {
  const box = composer();
  const s = server();
  s.down();
  await records(box);
  focus = false;
  wait(7_000);
  await written(box);
  await until(() => s.last()[0] === "off", "off");
  expect([s.last(), uploads, recordings]).toEqual([["off", undefined], 1, 1]);
});

test("Esc in the page, or a stop by click, is told within a second", async () => {
  const box = composer();
  const s = server();
  s.tap();
  await records(box);
  await settle(); // the page listens for Esc a moment after it draws the recording
  for (const [t, fn] of [...listeners]) if (t === "keydown") fn({ type: t, key: "Escape", code: "Escape", preventDefault: () => {} });
  await look();
  expect([s.last(), uploads, live]).toEqual([["off", undefined], 0, 0]);
  const before = s.answers.length;
  await look();
  expect(s.answers).toHaveLength(before);
});

test.each([["tapped", 0], ["held", HOLD_MS + 100]])("lost ends a %s dictation and writes it", async (_how, held) => {
  const box = composer();
  const s = server();
  s.down();
  await records(box);
  wait(held);
  if (!held) s.up();
  await settle(); // the up is acted on before the clock moves
  wait(900);
  s.lost();
  await written(box);
  expect(await s.got(2)).toEqual([["on", "Dictating"], ["off", undefined]]);
  expect([uploads, recordings, live]).toEqual([1, 1, 0]);
});

test("lost ends a conversation", async () => {
  bindConversation("m-1");
  composer();
  const s = server();
  s.down("conversation");
  await s.got(1);
  s.lost("conversation");
  expect((await s.got(2))[1]).toEqual(["off", "Conversation ended"]);
  expect(isRunning()).toBe(false);
});

test("lost with nothing running: off, and nothing starts", async () => {
  composer();
  const s = server();
  s.key("dictate", true, "p9", true);
  expect(await s.got(1)).toEqual([["off", undefined]]);
  expect([asked, recordings, isRunning()]).toEqual([0, 0, false]);
});

test("an up after another key's press ends its dictation and answers that newer press", async () => {
  const box = composer();
  const s = server();
  s.down();
  await records(box);
  s.down("conversation"); // p2, while the dictate key is still down
  await s.got(1);
  wait(HOLD_MS + 600);
  s.key("dictate", false, "p1");
  await written(box);
  await s.got(2);
  expect([s.answers.at(-1), texts]).toEqual([{ press: "p2", state: "off", say: WRITING }, ["halo"]]);
});

/** In a paused conversation the dictate key goes on with it: seen only when its press is not swallowed. */
async function dictateGoesOn(s: ReturnType<typeof server>): Promise<void> {
  s.tap("conversation");
  await until(() => s.last()[0] === "paused", "paused");
  s.tap();
  await until(() => s.last()[0] === "on", "on again");
  expect([getAppConversation().state === "paused", isRunning()]).toEqual([false, true]);
}

test("lost while the dictate key is down in a conversation: the next presses act", async () => {
  bindConversation("m-1");
  composer();
  const s = server();
  s.down("conversation");
  s.down();
  await s.got(2);
  s.lost();
  expect((await s.got(3))[2]).toEqual(["off", "Conversation ended"]);
  s.tap("conversation");
  expect((await s.got(4))[3]).toEqual(["on", "Conversation"]);
  await dictateGoesOn(s);
});

test("lost before the up of the press that stopped a dictation: the next tap starts a new one", async () => {
  const box = composer();
  const s = server();
  s.tap();
  await records(box);
  wait(900);
  s.down();
  s.lost();
  await written(box);
  expect((await s.got(3)).at(-1)).toEqual(["off", undefined]);
  s.tap();
  await records(box);
  wait(900);
  s.tap();
  await until(() => uploads === 2 && reads(box) === "Talk", "the second text");
  expect(recordings).toBe(2);
});

test("a dictate down whose up never came: the next press stops the dictation", async () => {
  const box = composer();
  const s = server();
  s.down();
  await records(box);
  wait(5_000);
  s.down();
  await written(box); // by the down alone
  s.up();
  await look();
  expect(await s.got(2)).toEqual([["on", "Dictating"], ["off", WRITING]]);
  expect([texts, uploads, recordings, live]).toEqual([["halo"], 1, 1, 0]);
});

test("a dictate down whose up never came, in a conversation: it goes on and the next press acts", async () => {
  bindConversation("m-1");
  composer();
  const s = server();
  s.down("conversation");
  s.down();
  wait(5_000);
  s.tap();
  expect(await s.got(3)).toEqual([["on", "Conversation"], ["on", "Conversation"], ["on", "Conversation"]]);
  s.down(); // again without an up
  await s.got(4);
  wait(5_000);
  await dictateGoesOn(s);
});

const quiet = () => Response.json({ error: MIC_SAY.quiet }, { status: 422 });
const heard = () => Response.json({ text: "halo" });

test.each([
  ["no speech in it", "en", quiet, "No speech was heard"],
  ["no speech in it, in Indonesian", "id", quiet, "Tidak ada ucapan yang terdengar"],
  ["still being written", "en", null, WRITING],
  ["written, with nothing to say", "en", heard, "Dictation stopped"],
] as const)("a dictation on a hidden page that ends by itself, %s: told why", async (_how, lang, answer, say) => {
  setCurrentLang(lang);
  const upload = Promise.withResolvers<Response>(); // held back while `answer` is null
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: string, init?: RequestInit) => (String(input) === TRANSCRIBE_PATH ? answer?.() ?? upload.promise : inner(input, init))) as typeof fetch;
  try {
    composer();
    const s = server();
    s.tap();
    await until(() => live === 1, "the microphone");
    await settle();
    Object.assign(document, { visibilityState: "hidden" });
    wait(MIC_MAX_MS); // its longest time: it stops by itself
    s.beat();
    await until(() => s.last()[0] === "off", "off");
    expect(s.last()).toEqual(["off", say]);
    upload.resolve(heard());
    if (answer !== quiet) await until(() => texts.length === 1, "the text");
  } finally { g.fetch = inner; }
});

const STILL = "Still writing your last words. Press again";
const OPEN_CHAT = "Open a chat in the dashboard first";

/** `during` runs while the words of a dictation are being written; then they arrive. */
async function whileWriting(during: (s: ReturnType<typeof server>) => Promise<void>): Promise<{ s: ReturnType<typeof server>; box: HTMLElement }> {
  const upload = Promise.withResolvers<Response>();
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: string, init?: RequestInit) => (String(input) === TRANSCRIBE_PATH ? upload.promise : inner(input, init))) as typeof fetch;
  try {
    const box = composer();
    const s = server();
    s.tap();
    await records(box);
    wait(900);
    s.tap();
    await until(() => reads(box) === "Writing it down…", "the writing");
    await during(s);
    setCurrentLang("en"); // the labels read below
    upload.resolve(heard());
    await written(box);
    return { s, box };
  } finally { upload.resolve(heard()); g.fetch = inner; }
}

test.each([
  ["dictate", "en", STILL],
  ["conversation", "id", "Masih menulis ucapan tadi. Tekan sekali lagi"],
  ["replies", "en", STILL],
] as const)("%s while the last words are written: told so (%s), and its up says nothing", async (action, lang, say) => {
  bindConversation("m-1");
  await whileWriting(async (s) => {
    setCurrentLang(lang);
    s.down(action);
    await s.got(3);
    wait(HOLD_MS + 600);
    s.up(action);
    await look();
    expect([(await s.got(3)).slice(2), recordings, live, isRunning()]).toEqual([[["blocked", say]], 1, 0, false]);
  });
});

test.each([["dictate", "Dictating"], ["conversation", "Conversation"]])("%s once the last words are written: it starts, though the press that came too early had no up", async (action, say) => {
  bindConversation("m-1");
  const { s, box } = await whileWriting(async (early) => { early.down(); await early.got(3); });
  s.tap(action);
  expect((await s.got(4)).slice(2)).toEqual([["blocked", STILL], ["on", say]]);
  if (action === "conversation") return void expect(isRunning()).toBe(true);
  await records(box);
  expect(recordings).toBe(2);
  wait(900);
  s.tap();
  await until(() => texts.length === 2 && reads(box) === "Talk", "the second text");
});

test("a conversation that a dialog or a chat without messages keeps from starting: open a chat", async () => {
  bindConversation("m-1");
  const s = server();
  const remove = offerVoice({ root: () => null, dictate: { press: () => false, release() {}, running: () => false } }); // a chat that takes no messages
  try {
    s.down("conversation");
    expect(await s.got(1)).toEqual([["none", OPEN_CHAT]]);
  } finally { remove(); }
  composer();
  const { querySelectorAll } = document;
  const dialog = draw(createElement("dialog")).firstChild;
  Object.assign(document, { querySelectorAll: () => [dialog] });
  try {
    s.down("conversation");
    expect((await s.got(2))[1]).toEqual(["none", OPEN_CHAT]);
  } finally { Object.assign(document, { querySelectorAll }); }
  expect([isRunning(), asked]).toEqual([false, 0]);
});

test("a dictation that does not start: what the mic said, else open a chat; the next press is not swallowed", async () => {
  let [said, presses]: [string | null, number] = [MIC_SAY.quiet, 0];
  const remove = offerVoice({ root: () => null, said: () => said, dictate: { press: () => { presses++; return false; }, release() {}, running: () => false } });
  try {
    const s = server();
    s.tap();
    expect(await s.got(1)).toEqual([["blocked", "No speech was heard"]]);
    said = null;
    s.tap();
    expect(await s.got(2)).toEqual([["blocked", "No speech was heard"], ["none", OPEN_CHAT]]);
    expect(presses).toBe(2);
  } finally { remove(); }
});

test("voice replies: on, off, not set up; while dictating nothing changes", async () => {
  const box = draw(createElement(VoiceButton, { managerId: "m-1", canConverse: true, canSwitch: true, working: false, send: () => undefined, onText: (t) => texts.push(t) }));
  const shows = (state: string) => until(() => markupOf(box).includes(`aria-label="Voice replies: ${state}`), state);
  const s = server();
  await shows("off");
  s.down("replies");
  await shows("on, answers are read aloud");
  s.down("replies");
  await shows("off");
  expect(await s.got(2)).toEqual([["off", "Voice replies on"], ["off", "Voice replies off"]]);
  s.tap();
  await records(box);
  s.down("replies");
  expect((await s.got(4))[3]).toEqual(["on", "Dictating"]);
  expect(repliesOn).toBe(false);
  wait(900);
  s.tap();
  await written(box);
  repliesReady = false;
  s.down("replies");
  await shows("on, once voice is set up");
  await settle();
  s.down("replies");
  expect((await s.got(7)).at(-1)).toEqual(["blocked", "Voice is not set up yet. Click to see why"]);
  (window as unknown as { location: { hash: string } }).location.hash = "";
});

test("no message box on screen: none", async () => {
  const s = server();
  s.tap();
  expect(await s.got(1)).toEqual([["none", "Open a chat in the dashboard first"]]);
  expect(asked).toBe(0);
});

test("in Indonesian", async () => {
  setCurrentLang("id");
  const s = server();
  s.tap();
  expect(await s.got(1)).toEqual([["none", "Buka satu chat di dashboard dulu"]]);
});

test("an unknown action or a broken frame is ignored", async () => {
  composer();
  const s = server();
  s.send("vkey", { type: "vkey", press: "p1", action: "erase", down: true });
  s.send("vkey", { type: "vkey", press: "p1", action: "dictate" });
  s.send("vkey", { type: "vkey", action: "dictate", down: true });
  await settle();
  expect([s.answers, asked]).toEqual([[], 0]);
});

test("the page's speech controls listen on its socket and stop with them", async () => {
  const sent: { type: string; state?: string }[] = [];
  let line: { onmessage: ((ev: { data: string }) => void) | null } | undefined;
  g.WebSocket = class {
    readyState = 1; onopen: (() => void) | null = null; onmessage: ((ev: { data: string }) => void) | null = null; onclose = null;
    constructor() { line = this; queueMicrotask(() => this.onopen?.()); }
    send(raw: string) { const f = JSON.parse(raw) as { type: string }; sent.push(f); if (f.type === "hello") this.onmessage?.({ data: JSON.stringify({ type: "ready", you: "test" }) }); }
    close() {}
  };
  composer();
  draw(createElement(SpeechControls));
  await until(() => sent.some((f) => f.type === "hello"), "the socket");
  line!.onmessage!({ data: JSON.stringify({ type: "vkey", press: "p1", action: "endConversation", down: true }) });
  await until(() => sent.some((f) => f.type === "vkeyed"), "the answer");
  expect(sent.find((f) => f.type === "vkeyed")).toEqual({ type: "vkeyed", press: "p1", state: "off" } as never);
});

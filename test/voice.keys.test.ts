import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { MicButton, TalkButton, useTalk } from "../src/web/components/mic.button.tsx";
import { SpeechControls } from "../src/web/components/speech.controls.tsx";
import { VoiceButton } from "../src/web/components/voice.button.tsx";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { VOICE_KEY_HREF } from "../src/web/lib/voice.replies.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { bindConversation, isRunning, resetAppConversation } from "../src/web/lib/conversation.app.ts";
import { setConversationOn } from "../src/web/lib/conversation.lock.ts";
import { MIC_SAY, TRANSCRIBE_PATH } from "../src/web/lib/mic.record.ts";
import { setOverrides } from "../src/web/lib/shortcuts.keys.ts";
import { resetListenCheck } from "../src/web/lib/speech.client.ts";
import { resetSpeechStop } from "../src/web/lib/voice.stop.ts";
import { createHold, dropVoicePress, HOLD_MS, listenVoice, offerVoice, voicePress, voiceTaker, type Dictate } from "../src/web/lib/voice.keys.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// ⌥V from the key to the text. The real page code runs; the microphone, the recorder, the host and the page's events are the test's.

const g = globalThis as unknown as Record<string, unknown>;
type Fn = (e: object) => void;
/** What listens on the window and the document, by type. */
const listeners = { window: [] as [string, Fn][], document: [] as [string, Fn][] };
let restoreDom = () => {};
let skipped = 0; // ms the clock was put forward
let live = 0; // microphones open now
let recordings = 0, uploads = 0;
let question: Promise<void>; // the owner's answer to the permission question
let texts: string[] = [];
let said: string | null = null;
let modals: Element[] = [];
const roots: Root[] = [];
let stopListening = () => {};

const FAKED = ["fetch", "MediaRecorder", "AudioContext", "Element"] as const;
const real = FAKED.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
const realMedia = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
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
/** Never runs, as when the browser holds it back: the clip then goes whole. */
class Context {
  state = "suspended"; sampleRate = 48_000;
  async resume() {}
  createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData() {} }; }
  createMediaStreamSource() { return { context: this, connect() {} }; }
  async close() {}
}

/** The few selectors this code asks for. */
function hits(el: Element, selector: string): boolean {
  return selector.split(",").map((s) => s.trim()).some((s) => {
    if (s.startsWith(".")) return (el.getAttribute("class") ?? "").split(" ").includes(s.slice(1));
    const attr = /^\[([\w-]+)(?:="?([\w-]+)"?)?\]$/.exec(s);
    if (attr) return attr[2] === undefined ? el.hasAttribute(attr[1]!) : el.getAttribute(attr[1]!) === attr[2];
    return el.tagName === s.toUpperCase();
  });
}
function hook(on: object, list: [string, Fn][]): () => void {
  const page = on as Record<string, unknown>;
  const { addEventListener: add, removeEventListener: remove } = page;
  page.addEventListener = (type: string, fn: Fn) => { list.push([type, fn]); };
  page.removeEventListener = (type: string, fn: Fn) => { const at = list.findIndex(([t, f]) => t === type && f === fn); if (at >= 0) list.splice(at, 1); };
  return () => Object.assign(page, { addEventListener: add, removeEventListener: remove });
}

beforeAll(() => {
  const old = installTinyDom();
  const doc = document as unknown as Record<string, unknown>;
  const { querySelectorAll, activeElement, visibilityState } = doc;
  const unhook = [hook(window, listeners.window), hook(document, listeners.document)];
  restoreDom = () => { unhook.forEach((f) => f()); Object.assign(doc, { querySelectorAll, activeElement, visibilityState }); old(); };
  doc.querySelectorAll = () => modals;
  Object.defineProperty(proto, "parentElement", { configurable: true, get(this: Element) { return this.parentNode; } });
  Object.defineProperty(proto, "disabled", { configurable: true, get(this: Element) { return this.hasAttribute("disabled"); } });
  proto.closest = function (this: Element, s: string) { for (let x: Element | null = this; x; x = x.parentElement) if (hits(x, s)) return x; return null; };
  Object.assign(g, {
    Element: proto.constructor, MediaRecorder: Recorder, AudioContext: Context,
    fetch: (async (input: string) => {
      const path = String(input).split("?")[0]!;
      if (path === "/api/session") return Response.json({ write: true, token: "t" }); // test-only token
      if (path === "/api/config") return Response.json({ settings: [] });
      if (path === "/api/speech") return Response.json({ listenReady: true, speakReady: true });
      if (path === TRANSCRIBE_PATH) { uploads++; return Response.json({ text: "halo", notice: null }); }
      return Response.json({});
    }) as unknown as typeof fetch,
  });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => {
    await question;
    live++;
    let on = true;
    return { getTracks: () => [{ stop: () => { if (on) { on = false; live--; } } }] };
  } } });
  Date.now = () => realNow() + skipped;
});
beforeEach(() => {
  [live, recordings, uploads, texts, said, modals, question] = [0, 0, 0, [], null, [], Promise.resolve()];
  resetSession(); resetListenCheck(); setOverrides([]);
  resetSpeechStop(); // a reply another file left playing draws a bar this DOM cannot measure
  focusOn(null);
  stopListening = listenVoice();
});
afterEach(() => {
  const open = live;
  setConversationOn(false);
  flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
  stopListening();
  expect(open).toBe(0); // no test may end with a microphone on
  expect(voiceTaker()).toBeNull();
});
afterAll(async () => {
  await Bun.sleep(20); // React still looks at the window after its last draw
  Date.now = realNow;
  for (const [k, d] of real) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
  if (realMedia) Object.defineProperty(navigator, "mediaDevices", realMedia); else delete (navigator as unknown as Record<string, unknown>).mediaDevices;
  proto.closest = realClosest;
  delete proto.disabled;
  delete proto.parentElement;
  resetSession(); resetListenCheck(); setOverrides([]);
  restoreDom();
});

const focusOn = (el: Element | null) => { (document as unknown as { activeElement: Element | null }).activeElement = el; };
const wait = (ms: number) => { skipped += ms; };
async function until(ok: () => boolean, what: string): Promise<void> {
  for (const end = realNow() + 2_000; !ok(); await Bun.sleep(2)) if (realNow() > end) throw new Error(`never came: ${what}`);
}
/** Lets the page answer whatever it was asked. */
const settle = () => Bun.sleep(30);
function fire(on: keyof typeof listeners, type: string, e: object = {}): boolean {
  let taken = false;
  for (const [t, fn] of [...listeners[on]]) if (t === type) fn({ type, preventDefault: () => { taken = true; }, ...e });
  return taken;
}
const V = { key: "√", code: "KeyV", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, target: null };
/** Each returns whether the page kept the key from typing. */
const down = (e: object = {}) => fire("window", "keydown", { ...V, ...e });
const up = (e: object = {}) => fire("window", "keyup", { ...V, ...e });
const esc = () => fire("window", "keydown", { ...V, key: "Escape", code: "Escape" });

function draw(node: ReactNode): HTMLElement {
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  flushSync(() => root.render(node));
  return box;
}
/** A message box with its mic; `name` goes before the text it gets. */
function Composer({ name = "", inert = false }: { name?: string; inert?: boolean }) {
  const talk = useTalk({ onText: (t) => texts.push(name + t) });
  said = talk.mic.message;
  return createElement("div", { inert }, createElement("div", { "data-composer-stack": "" }, createElement("textarea"), createElement(TalkButton, { talk })));
}
const composer = (props: { name?: string; inert?: boolean } = {}) => draw(createElement(Composer, props));
const note = (name: string) => draw(createElement("article", null, createElement(MicButton, { onText: (t: string) => texts.push(name + t) })));
const reads = (box: HTMLElement) => /aria-label="(Talk|Cancel|Stop and write it down|Writing it down…)"/.exec(markupOf(box))?.[1];
const idle = (box: HTMLElement) => until(() => reads(box) === "Talk", "the idle button");
const records = (box: HTMLElement) => until(() => reads(box) === "Stop and write it down", "the recording");
const written = (n = 1) => until(() => texts.length >= n, "the text");

test("tap or hold: under 400 ms it goes on, from 400 ms letting go ends it, and a lost key ends it at any length", () => {
  let at = 0;
  const did: string[] = [];
  let on = false;
  const mic: Dictate = { press: () => { did.push(on ? "stop" : "start"); on = !on; return on; }, release: () => { did.push("release"); on = false; }, running: () => on };
  const hold = createHold(() => at);
  const pressed = (ms: number, lost = false) => { did.length = 0; hold.down(mic); hold.down(mic); at += ms; hold.up(lost); hold.up(lost); return did.join(); };
  expect(pressed(HOLD_MS - 1)).toBe("start");
  expect(pressed(HOLD_MS + 500)).toBe("stop"); // the press that ends it ends it once, however long it is
  expect(pressed(HOLD_MS)).toBe("start,release");
  expect(pressed(1, true)).toBe("start,release");
  did.length = 0;
  hold.down(mic); hold.forget({ ...mic, release: () => {} }); hold.forget(); at += 900; hold.up();
  expect(did).toEqual(["start"]);
});

test("a tap starts and goes on after the key is up; the next tap stops it once and the words are written", async () => {
  const box = composer();
  expect(down()).toBe(true);
  wait(150);
  up();
  await records(box);
  wait(2_000);
  await settle();
  expect([reads(box), recordings]).toEqual(["Stop and write it down", 1]);
  down(); wait(900); up(); // a slow second press is still only the stop
  await written();
  await settle();
  expect([texts, uploads, recordings, reads(box)]).toEqual([["halo"], 1, 1, "Talk"]);
});

test("held 900 ms it stops on release and writes; the repeats begin nothing and type nothing, also once Alt is up", async () => {
  const box = composer();
  down();
  await records(box);
  wait(900);
  for (let i = 0; i < 5; i++) expect(down({ repeat: true })).toBe(true);
  up({ key: "Alt", code: "AltLeft", altKey: false }); // Alt first, the letter still down
  expect(down({ repeat: true, altKey: false, key: "v" })).toBe(true);
  up({ altKey: false });
  await written();
  await idle(box);
  expect([texts, uploads, recordings]).toEqual([["halo"], 1, 1]);
  expect(down({ altKey: false, key: "v" })).toBe(false); // a plain v types again
  expect(reads(box)).toBe("Talk");
});

test.each([
  ["another window", () => fire("window", "blur")],
  ["another page", () => fire("window", "pagehide")],
  ["a hidden tab", () => { Object.assign(document, { visibilityState: "hidden" }); fire("document", "visibilitychange"); Object.assign(document, { visibilityState: "visible" }); }],
  ["a mouse move without Alt", () => fire("window", "pointermove", { ...V, altKey: false })],
  ["a click without Alt", () => fire("window", "pointerdown", { ...V, altKey: false })],
  ["a later key without Alt", () => fire("window", "keydown", { ...V, altKey: false, key: "a", code: "KeyA" })],
])("held, then its end is lost to %s: it stops and writes, once", async (_what, lose) => {
  const box = composer();
  down();
  await records(box);
  wait(900);
  fire("window", "pointermove", V); // Alt is still down
  await settle();
  expect(reads(box)).toBe("Stop and write it down");
  lose();
  await written();
  up();
  await settle();
  expect([texts, uploads, recordings, reads(box)]).toEqual([["halo"], 1, 1, "Talk"]);
});

test("held, then Esc, then let go: the clip is dropped, nothing is written and nothing starts again", async () => {
  const box = composer();
  down();
  await records(box);
  await settle(); // the page listens for Esc a moment after it draws the recording
  wait(900);
  expect(esc()).toBe(true);
  up();
  await idle(box);
  await settle();
  expect([texts, uploads, recordings, said]).toEqual([[], 0, 1, null]);
});

test("let go while the browser still asks: a hold gives up with a sentence, a tap records after Allow", async () => {
  const first = Promise.withResolvers<void>();
  question = first.promise;
  const box = composer();
  down(); wait(HOLD_MS); up();
  await until(() => said !== null, "the sentence");
  expect([said, reads(box)]).toEqual([MIC_SAY.notOpen, "Talk"]);
  first.resolve();
  await settle();
  expect([live, recordings, reads(box)]).toEqual([0, 0, "Talk"]);

  const second = Promise.withResolvers<void>();
  question = second.promise;
  down(); wait(100); up();
  second.resolve();
  await records(box);
  wait(900);
  down(); up();
  await written();
  expect([texts, recordings]).toEqual([["halo"], 1]);
});

test("a hold too short for words says to hold the key", async () => {
  const box = composer();
  down();
  await records(box);
  wait(HOLD_MS + 50);
  up();
  await until(() => said !== null, "the sentence");
  expect([said, uploads, reads(box)]).toEqual([MIC_SAY.heldShort, 0, "Talk"]);
});

test("a quick double tap leaves nothing on, before and after the microphone opens", async () => {
  const box = composer();
  down(); up(); down(); up();
  await settle();
  expect([live, recordings, reads(box), uploads]).toEqual([0, 0, "Talk", 0]);
  down(); up();
  await records(box);
  down(); up(); down(); up(); // the second one comes while the first is still stopping
  await settle();
  expect([live, recordings, reads(box), uploads]).toEqual([0, 1, "Talk", 0]);
});

test("key and button share one recording, whichever began it", async () => {
  const box = composer();
  down(); up();
  await records(box);
  wait(900);
  press(box, "Stop and write it down");
  await written(1);
  await idle(box);
  press(box, "Talk");
  await records(box);
  wait(900);
  down(); up();
  await written(2);
  await settle();
  expect([texts, recordings, uploads]).toEqual([["halo", "halo"], 2, 2]);
});

test("in a terminal or code editor the key stays theirs", async () => {
  const box = composer();
  for (const className of ["xterm", "monaco-editor"]) {
    const target = draw(createElement("div", { className }, createElement("textarea"))).firstChild!.firstChild;
    expect(down({ target })).toBe(false);
    up({ target });
  }
  await settle();
  expect([reads(box), recordings]).toEqual(["Talk", 0]);
});

test("the message box leaves while the key is held: microphone off, nothing written, no listener and no offer left", async () => {
  const before = listeners.window.length;
  const box = composer();
  down();
  await records(box);
  expect(live).toBe(1);
  wait(900);
  flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
  expect([live, voiceTaker()]).toEqual([0, null]);
  up();
  await settle();
  expect([texts, uploads, listeners.window.length]).toEqual([[], 0, before]);
  stopListening();
  const ours = (list: [string, Fn][]) => list.filter(([t]) => ["keydown", "keyup", "pointerdown", "pointermove", "blur", "pagehide", "visibilitychange"].includes(t));
  expect([ours(listeners.window), ours(listeners.document)]).toEqual([[], []]);
});

test("the user's own key works the same and the old one does nothing; the button names the key that works", async () => {
  const box = composer();
  expect(markupOf(box)).toContain('aria-keyshortcuts="Alt+V"');
  flushSync(() => setOverrides(["dictate=Alt+KeyG"]));
  expect(markupOf(box)).toContain('aria-keyshortcuts="Alt+G"');
  expect(down()).toBe(false);
  up();
  await settle();
  expect(recordings).toBe(0);
  const G = { key: "©", code: "KeyG" };
  expect(down(G)).toBe(true);
  await records(box);
  wait(900);
  up(G);
  await written();
  expect(texts).toEqual(["halo"]);
});

test("with no mic on the page the key is left alone", () => {
  expect([down(), down({ repeat: true }), voicePress("dictate", true)]).toEqual([false, false, false]);
  up();
});

test("while a conversation runs, or the message box is folded away, nothing starts and nothing is typed", async () => {
  const box = composer();
  flushSync(() => setConversationOn(true));
  expect(down()).toBe(true);
  wait(900);
  up();
  await settle();
  flushSync(() => setConversationOn(false));
  const folded = composer({ inert: true });
  expect(down()).toBe(true);
  up();
  await settle();
  expect([reads(box), reads(folded), recordings, texts]).toEqual(["Talk", "Talk", 0, []]);
});

test("who takes it: the box with the focus, else the newest message box; a note's mic only while the focus is in the note", async () => {
  const [a, b, n] = [composer({ name: "a:" }), composer({ name: "b:" }), note("n:")];
  const say = async (focus: Element | null) => {
    focusOn(focus);
    down(); up();
    const box = await until(() => [a, b, n].some((x) => reads(x) === "Stop and write it down"), "a recording").then(() => [a, b, n].find((x) => reads(x) === "Stop and write it down")!);
    focusOn(null); // it is stopped wherever the focus went
    wait(900);
    down(); up();
    await written(texts.length + 1);
    await idle(box);
    return texts.at(-1);
  };
  expect(await say(null)).toBe("b:halo");
  expect(await say(a.firstChild!.firstChild!.firstChild as Element)).toBe("a:halo");
  expect(await say(n.firstChild!.firstChild as Element)).toBe("n:halo");
  expect(recordings).toBe(3);
});

test("an open dialog leaves only the mic inside it; without one the key is left alone", async () => {
  composer({ name: "page:" });
  const dialog = draw(createElement("dialog", null, createElement(Composer, { name: "dialog:" })));
  composer({ name: "newer:" });
  modals = [dialog.firstChild as Element];
  down();
  await records(dialog);
  wait(900);
  up();
  await written();
  expect(texts).toEqual(["dialog:halo"]);
  modals = [draw(createElement("dialog")).firstChild as Element];
  expect(down()).toBe(false);
  up();
});

test("an offer lasts until its removal, and a press needs no key event", () => {
  const did: string[] = [];
  const off = offerVoice({ root: () => null, managerId: "m-1", dictate: { press: () => { did.push("press"); return true; }, release: () => did.push("release"), running: () => false } });
  expect([voiceTaker()?.managerId, voicePress("dictate", true)]).toEqual(["m-1", true]);
  wait(900);
  voicePress("dictate", false);
  off();
  expect([did, voicePress("dictate", true)]).toEqual([["press", "release"], false]);
});

test("a dropped press ends nothing, however long it was, and the next one acts", () => {
  const did: string[] = [];
  const off = offerVoice({ root: () => null, dictate: { press: () => { did.push("press"); return true; }, release: () => did.push("release"), tapped: () => did.push("tapped"), running: () => false } });
  voicePress("dictate", true);
  wait(900);
  dropVoicePress();
  expect([did, voicePress("dictate", false)]).toEqual([["press", "tapped"], false]);
  voicePress("dictate", true);
  voicePress("dictate", false);
  off();
  expect(did).toEqual(["press", "tapped", "press", "tapped"]);
});

test("the key that ends a conversation changes nothing while he dictates, tapped or held, and types nothing", async () => {
  const E = { key: "Dead", code: "KeyE", shiftKey: true };
  const box = composer();
  for (const held of [false, true]) {
    texts = [];
    down();
    if (!held) up();
    await records(box);
    wait(900);
    expect([down(E), down({ ...E, repeat: true })]).toEqual([true, true]);
    up(E);
    await settle();
    expect([reads(box), texts, live, isRunning()]).toEqual(["Stop and write it down", [], 1, false]);
    if (!held) down();
    up();
    await written();
    await idle(box);
    expect(texts).toEqual(["halo"]);
  }
});

test("a chat that takes no messages: the talk key starts nothing with the chat before it", async () => {
  resetAppConversation();
  bindConversation("m-before");
  try {
    draw(createElement(VoiceButton, { managerId: "m-1", canConverse: false, canSwitch: false, working: false, send: () => undefined, onText: () => undefined }));
    expect(voiceTaker()).not.toBeNull();
    expect(down({ key: "◊", shiftKey: true })).toBe(true);
    up({ key: "◊", shiftKey: true });
    await settle();
    expect([isRunning(), live]).toEqual([false, 0]);
  } finally { resetAppConversation(); closeManagersSocket(); }
});

test("the replies key does what a click on the button does: on, off, or open the voice settings; without a button it does nothing", async () => {
  const S = { key: "Í", code: "KeyS", shiftKey: true };
  const inner = g.fetch as typeof fetch;
  const page = window as unknown as { location: { hash: string } };
  const puts: boolean[] = [];
  let ready = true;
  g.fetch = (async (input: string, init?: RequestInit) => {
    if (!String(input).startsWith("/api/voice/replies")) return inner(input, init);
    const on = init?.method === "PUT" ? (JSON.parse(String(init.body)) as { on: boolean }).on : puts.at(-1) ?? false;
    if (init?.method === "PUT") puts.push(on);
    return Response.json({ state: { web: { "m-1": { on } }, telegram: null, ready, why: null } });
  }) as typeof fetch;
  const chat = (canSwitch: boolean) => draw(createElement(VoiceButton, { managerId: "m-1", canConverse: true, canSwitch, working: false, send: () => undefined, onText: (t) => texts.push(t) }));
  const shows = (box: HTMLElement, state: string) => until(() => markupOf(box).includes(`aria-label="Voice replies: ${state}`), state);
  try {
    const box = chat(true);
    expect(voiceTaker()?.managerId).toBe("m-1");
    // The button is there from the first paint, before the state is read: a click turns replies on, so the key does too.
    down(S); up(S);
    await shows(box, "on, answers are read aloud");
    await settle();
    expect(puts).toEqual([true]);
    down(S); up(S);
    await shows(box, "off");
    await settle();
    expect(puts).toEqual([true, false]);
    puts.length = 0;
    down(); up(); // dictation: neither this key nor the talk key does anything
    await records(box);
    down(S); up(S);
    down({ key: "◊", shiftKey: true }); up({ key: "◊", shiftKey: true });
    await settle();
    expect([puts, live, isRunning()]).toEqual([[], 1, false]);
    wait(2_000);
    down(); up();
    await written();
    await idle(box);
    expect(down(S)).toBe(true);
    up(S);
    await shows(box, "on, answers are read aloud");
    down(S); up(S);
    await shows(box, "off");
    expect(puts).toEqual([true, false]);
    ready = false;
    down(S); up(S);
    await shows(box, "on, once voice is set up");
    await settle();
    down(S); up(S);
    expect([puts, page.location.hash]).toEqual([[true, false, true], VOICE_KEY_HREF]);
    chat(false); // a read-only page: no button
    down(S); up(S);
    await settle();
    expect(puts).toHaveLength(3);
  } finally { page.location.hash = ""; g.fetch = inner; closeManagersSocket(); }
});

test("the page's speech controls bring the key along and take it away", async () => {
  stopListening();
  const box = composer();
  expect(down()).toBe(false);
  draw(createElement(SpeechControls));
  await settle();
  expect(down()).toBe(true);
  await records(box);
  wait(900);
  up();
  await written();
  flushSync(() => roots.pop()!.unmount());
  expect(down()).toBe(false);
});

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { SEEN_KEY } from "../src/web/lib/chat.seen.ts";
import { CALL_TRIES_MS, resetUnsent, unsentCalls, UNSENT_KEY } from "../src/web/lib/call.unsent.ts";
import { chatDraftKey, loadDraft } from "../src/web/lib/chat.draft.ts";
import { attachChat, resetAppConversation } from "../src/web/lib/conversation.app.ts";
import { holdPlainMic, setConversationOn } from "../src/web/lib/conversation.lock.ts";
import type { Hear } from "../src/web/lib/conversation.vad.ts";
import { resetCuePrefs } from "../src/web/lib/cue.options.ts";
import { MIC_SAY } from "../src/web/lib/mic.record.ts";
import { resetVoiceBrowser } from "../src/web/lib/voice.browser.ts";
import { putReplies, REPLIES_API, switchReplies } from "../src/web/lib/voice.replies.ts";
import { addSpeechPlayer, resetSpeechStop, setSpeechElsewhere } from "../src/web/lib/voice.stop.ts";
import { openTabAudio } from "../src/web/lib/voice.unlock.ts";
import { FRAME_MS } from "../src/web/lib/wake.ears.ts";
import { dismissWakeNote, getWake, HELD_MS, resetWake, RETRY_MS, SENT_MS, startWake, toggleWake, turnOffWake, WAKE_KEY, type WakeEnv } from "../src/web/lib/wake.app.ts";
import { OWED_KEY } from "../src/web/lib/wake.owed.ts";
import { earMuted, earReads, READS_KEY } from "../src/web/lib/wake.reads.ts";
import { sendWorkspaceMessage, type Spoken } from "../src/web/lib/workspace.client.ts";

const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, window: g.window, document: g.document, fetch: globalThis.fetch };
const tick = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

let store: Map<string, string>;
let posts: { url: string; headers: Record<string, string>; body: unknown }[];
let heard: string;
let transcribeFails: number | null;
let transcribed: (() => Promise<void>) | null;
let otherRecords: boolean;
let mics: { stopped: boolean }[];
let micFails: (() => Error | null);
let ctxState: string;
let later: (() => void)[];
let waits: { fn: () => void; ms: number }[];
/** The dashboard answers a message only after this many asks. */
let downFor: number;
/** The chats whose voice replies are on; null for a host that does not know them. */
let speakers: Set<string> | null;
let puts: string[];
let ear: { frame: (s: Float32Array, h: Hear) => void; gone: () => void } | null;
let end: (() => void) | null;
let warn: ReturnType<typeof spyOn>;

/** Web Locks for one name, as the browser queues them. */
function fakeLocks() {
  let busy = false;
  const queue: (() => void)[] = [];
  const run = async (fn: (l: unknown) => unknown) => { busy = true; try { return await fn({}); } finally { busy = false; queue.shift()?.(); } };
  return { request: async (_: string, o: { ifAvailable?: boolean; signal?: AbortSignal }, fn: (l: unknown) => unknown) => {
    if (!busy) return run(fn);
    if (o.ifAvailable) return fn(null);
    await new Promise<void>((go, no) => { queue.push(go); o.signal?.addEventListener("abort", () => no(new Error("aborted"))); });
    return run(fn);
  } };
}
const env = (over: Partial<WakeEnv> = {}): Partial<WakeEnv> => ({
  mic: async () => {
    const err = micFails();
    if (err) throw err;
    const m = { stopped: false };
    mics.push(m);
    return { getTracks: () => [{ stop: () => { m.stopped = true; } }] } as never;
  },
  context: () => ({ get state() { return ctxState; }, resume: () => (ctxState === "running" ? Promise.resolve() : new Promise(() => {})), close: async () => undefined, onstatechange: null }) as never,
  ears: async (_ctx, stream, d) => { ear = d; return () => { ear = null; stream.getTracks().forEach((t) => t.stop()); }; },
  locks: () => undefined,
  later: (fn, ms) => { later.push(fn); waits.push({ fn, ms }); return () => { later = later.filter((f) => f !== fn); waits = waits.filter((w) => w.fn !== fn); }; },
  greeting: async () => null,
  micElsewhere: async () => otherRecords,
  ...over,
});
const openMics = () => mics.filter((m) => !m.stopped).length;
async function speak(ms: number): Promise<void> { for (let t = 0; t < ms; t += FRAME_MS) ear?.frame(new Float32Array(512).fill(0.1), { rms: 0.1, prob: 0.99 }); await tick(); }
async function quiet(ms: number): Promise<void> { for (let t = 0; t < ms; t += FRAME_MS) ear?.frame(new Float32Array(512), { rms: 0.001, prob: 0 }); await tick(); }
/** The waits of this length run out. */
async function runOut(ms: number): Promise<void> { const due = waits.filter((w) => w.ms === ms); waits = waits.filter((w) => w.ms !== ms); due.forEach((w) => w.fn()); await tick(); }
/** One call with a sentence, all the way to its send. */
async function call(text: string): Promise<void> { heard = text; await speak(1200); await quiet(500); await quiet(3200); await tick(10); }

beforeEach(() => {
  store = new Map(); posts = []; heard = ""; transcribeFails = null; transcribed = null; otherRecords = false; mics = []; micFails = () => null; ctxState = "running"; later = []; waits = []; downFor = 0; ear = null; speakers = null; puts = [];
  setCurrentLang("en");
  resetSession(); resetCuePrefs(); resetAppConversation(); resetVoiceBrowser(); resetUnsent();
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  g.window = new EventTarget();
  g.document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ token: "t" });
    if (init?.method === "POST") posts.push({ url, headers: init.headers as Record<string, string>, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
    if (url === "/api/speech/transcribe" && !(init?.headers as Record<string, string>)["x-wake"]) await transcribed?.();
    if (url === "/api/speech/transcribe") return transcribeFails ? Response.json({ error: "Busy." }, { status: transcribeFails }) : Response.json({ text: heard });
    if (url === REPLIES_API && speakers) {
      if (init?.method === "PUT") {
        const b = JSON.parse(String(init.body)) as { managerId: string; on: boolean; soft?: boolean };
        puts.push(`${b.managerId} ${b.on ? "on" : "off"}${b.soft ? " soft" : ""}`);
        if (b.on) speakers.add(b.managerId); else speakers.delete(b.managerId);
      }
      return Response.json({ state: { web: Object.fromEntries([...speakers].map((id) => [id, { on: true, at: 1, by: "owner" }])), ready: true, why: null } });
    }
    if (url.endsWith("/messages") && downFor-- > 0) throw new TypeError("fetch failed");
    return Response.json({ accepted: true, settings: [] });
  }) as never;
  warn = spyOn(console, "warn").mockImplementation(() => undefined);
  resetWake(env());
  end = startWake();
});
afterEach(() => {
  end?.();
  resetWake(); resetAppConversation(); resetVoiceBrowser(); setConversationOn(false);
  g.localStorage = saved.localStorage; g.window = saved.window; g.document = saved.document; globalThis.fetch = saved.fetch;
  warn.mockRestore();
});

test("off until he presses it; kept in this browser, back after a reload, and the microphone is closed when off", async () => {
  await tick();
  expect([getWake().state, mics.length]).toEqual(["off", 0]);
  toggleWake();
  await tick();
  expect([getWake().on, getWake().state, openMics(), store.get(WAKE_KEY)]).toEqual([true, "waiting", 1, "on"]);
  end!();
  expect(openMics()).toBe(0);
  end = startWake(); // the page loads again
  await tick();
  expect([getWake().state, openMics()]).toEqual(["waiting", 1]);
  toggleWake();
  expect([getWake().on, getWake().state, openMics(), store.get(WAKE_KEY)]).toEqual([false, "off", 0, "off"]);
});

test("case 1: a call in the open chat goes through that chat as called words; the checks say that they are checks", async () => {
  const lent: [string, Spoken | undefined][] = [];
  attachChat("m-open", { send: async (t, s) => { lent.push([t, s]); return true; }, working: () => false });
  toggleWake();
  await tick();
  await call("Hai manager, cek pekerjaan hari ini.");
  expect(lent).toEqual([["Cek pekerjaan hari ini.", "called"]]);
  expect(getWake().state).toBe("waiting");
  const wrote = posts.filter((p) => p.url === "/api/speech/transcribe");
  expect(wrote.at(0)!.headers["x-wake"]).toBe("1");
  expect(wrote.at(-1)!.headers["x-wake"]).toBeUndefined();
});

test("on a page without a chat the words go to the chat opened last, dictated and aloud", async () => {
  store.set("cm-workspace-last-root", "r1");
  store.set("cm-workspace-last-chat:r1", "m-last");
  toggleWake();
  await tick();
  await call("Oke manager, buka laporan");
  const msg = posts.find((p) => p.url.endsWith("/messages"))!;
  expect(msg.url).toBe("/api/managers/m-last/messages");
  expect(msg.body).toMatchObject({ text: "Buka laporan", dictated: true, aloud: true });
});

/** A voice of this tab that writes down what is asked of it. */
function fakePlayer() {
  const asked: string[] = [];
  const off = addSpeechPlayer({ active: () => false, stop: () => { asked.push("stop"); return false; }, pause: () => { asked.push("wait"); }, resume: () => { asked.push("go on"); }, paused: () => false, who: () => undefined });
  return { asked, off };
}

test("from his call until his words are sent an answer that arrives waits; then it is read", async () => {
  const p = fakePlayer();
  let atSend: string[] = [];
  attachChat("m-open", { send: async () => { atSend = [...p.asked]; return true; }, working: () => false });
  toggleWake();
  await tick();
  await call("Hai manager, cek pekerjaan hari ini.");
  expect(atSend).toEqual(["stop", "wait"]);
  expect(p.asked).toEqual(["stop", "wait", "go on"]);
  p.off();
});

test("switched off in the middle of his sentence, the other voices go on", async () => {
  const p = fakePlayer();
  attachChat("m-open", { send: async () => true, working: () => false });
  toggleWake();
  await tick();
  heard = "Hai manager, cek";
  await speak(1200); await quiet(500);
  expect([getWake().state, p.asked]).toEqual(["called", ["stop", "wait"]]);
  toggleWake();
  expect(p.asked.at(-1)).toBe("go on");
  p.off();
});

test("a send that fails is told, and so is nobody to send to", async () => {
  const off = attachChat("m-open", { send: async () => ({ failed: "Network down (no answer)." }), working: () => false });
  toggleWake();
  await tick();
  await call("Hai manager, cek ini");
  expect(getWake()).toMatchObject({ state: "waiting", note: { text: "Not sent, your words are kept in the chat box. Network down (no answer).", href: null } });
  off();
  setCurrentLang("id");
  await call("Hai manager, cek ini");
  expect(getWake().note?.text).toBe("Belum ada manager tujuan kirim. Buka sebuah chat dulu.");
  dismissWakeNote();
  expect(getWake()).toEqual({ on: true, state: "waiting", note: null });
});

test("case 7: the mic button, a note or a Conversation gets the microphone at once; then it waits by itself", async () => {
  const lent: string[] = [];
  attachChat("m-open", { send: async (t) => { lent.push(t); return true; }, working: () => false });
  toggleWake();
  await tick();
  heard = "Hai manager, cek";
  await speak(1200);
  await quiet(500);
  expect(getWake().state).toBe("called");
  const free = holdPlainMic("note");
  expect([getWake().state, openMics()]).toEqual(["aside", 0]);
  free();
  await tick();
  expect([getWake().state, openMics()]).toEqual(["waiting", 1]);
  await quiet(5000);
  expect(lent).toEqual([]); // the half sentence is gone
  setConversationOn(true);
  expect([getWake().state, openMics()]).toEqual(["aside", 0]);
  setConversationOn(false);
  await tick();
  expect(getWake().state).toBe("waiting");
});

test("another microphone is taken while the whole sentence is written down: it still goes, and a failure is told", async () => {
  const lent: string[] = [];
  attachChat("m-open", { send: async (t) => { lent.push(t); return { failed: "Network down (no answer)." }; }, working: () => false });
  toggleWake();
  await tick();
  let written = () => {};
  transcribed = () => new Promise((r) => { written = r; });
  await call("Hai manager, cek pekerjaan hari ini.");
  expect(getWake().state).toBe("writing");
  const free = holdPlainMic("note");
  expect([getWake().state, openMics()]).toEqual(["aside", 0]);
  written();
  await tick(10);
  expect(lent).toEqual(["Cek pekerjaan hari ini."]);
  expect(getWake()).toMatchObject({ state: "aside", note: { text: "Not sent, your words are kept in the chat box. Network down (no answer)." } });
  free();
  await tick();
  await call("Hai manager, cek yang kedua.");
  const again = holdPlainMic("note");
  toggleWake(); // switched off now: nothing of it goes
  written();
  await tick(10);
  expect(lent).toHaveLength(1);
  again();
});

test("while another tab records for him nothing he says is a call here", async () => {
  const lent: string[] = [];
  attachChat("m-open", { send: async (t) => { lent.push(t); return true; }, working: () => false });
  toggleWake();
  await tick();
  otherRecords = true;
  await call("Hai manager, cek ini.");
  expect([posts.filter((p) => p.url !== "/api/speech/warm"), lent, getWake().state]).toEqual([[], [], "waiting"]);
  otherRecords = false;
  await call("Hai manager, cek itu.");
  expect(lent).toEqual(["Cek itu."]);
});

test("a call also ends what another page of his reads aloud", async () => {
  let cuts = 0;
  resetSpeechStop(async () => { cuts++; });
  attachChat("m-open", { send: async () => true, working: () => false });
  toggleWake();
  await tick();
  await call("Hai manager, cek ini.");
  expect(cuts).toBe(0);
  setSpeechElsewhere(true);
  await call("Hai manager, cek itu.");
  expect(cuts).toBe(1);
  setSpeechElsewhere(false);
  resetSpeechStop();
});

test("a hidden tab that listens means the chat he looks at in another tab; its own again when he comes back to it", async () => {
  const lent: string[] = [];
  attachChat("m-here", { send: async (t) => { lent.push(t); return true; }, working: () => false });
  const here = store.get(SEEN_KEY)!;
  expect(here.split(" ")[1]).toBe("m-here");
  toggleWake();
  await tick();
  store.set(SEEN_KEY, "other-tab m-there");
  await call("Hai manager, cek ini.");
  expect(lent).toEqual([]);
  expect(posts.find((p) => p.url.endsWith("/messages"))?.url).toBe("/api/managers/m-there/messages");
  (g.window as EventTarget).dispatchEvent(new Event("focus"));
  expect(store.get(SEEN_KEY)).toBe(here);
  await call("Hai manager, cek itu.");
  expect(lent).toEqual(["Cek itu."]);
});

test("case 8: a refused microphone says so and turns the switch off", async () => {
  micFails = () => Object.assign(new Error("no"), { name: "NotAllowedError" });
  g.window = Object.assign(new EventTarget(), { isSecureContext: true });
  toggleWake();
  await tick();
  expect(getWake()).toEqual({ on: false, state: "failed", note: { text: MIC_SAY.blocked, href: null } });
  expect(store.get(WAKE_KEY)).toBe("off");
  setConversationOn(true); // others may record; the word about it stays
  expect(getWake().state).toBe("failed");
  setConversationOn(false);
  dismissWakeNote();
  expect(getWake()).toEqual({ on: false, state: "off", note: null });
});

test("case 8: an unplugged microphone is tried again, then told; the next press starts anew", async () => {
  toggleWake();
  await tick();
  micFails = () => Object.assign(new Error("gone"), { name: "NotFoundError" });
  ear!.gone();
  for (let i = 0; i < RETRY_MS.length; i++) {
    expect([getWake().state, later.length, openMics()]).toEqual(["starting", 1, 0]);
    later.shift()!();
    await tick();
  }
  expect(getWake()).toEqual({ on: true, state: "failed", note: { text: MIC_SAY.none, href: null } });
  micFails = () => null;
  toggleWake();
  toggleWake();
  await tick();
  expect(getWake()).toEqual({ on: true, state: "waiting", note: null });
});

test("case 9: three failed checks in a row leave a note that says why; it listens on", async () => {
  toggleWake();
  await tick();
  transcribeFails = 500;
  for (let i = 1; i <= 3; i++) {
    await speak(1200);
    await quiet(1200);
    expect(getWake().note?.text ?? null).toBe(i < 3 ? null : "The call “hai manager” can't be heard right now. Busy.");
  }
  expect(getWake().state).toBe("waiting");
  transcribeFails = null;
  await speak(1200);
  await quiet(1200);
  expect(getWake().note).toBeNull();
});

test("case 10: while another tab listens this one waits, and takes over when it ends", async () => {
  const locks = fakeLocks();
  let closeOther = () => {};
  void locks.request("cm-wake", {}, () => new Promise<void>((r) => { closeOther = r; }));
  end!();
  resetWake(env({ locks: () => locks as never }));
  end = startWake();
  toggleWake();
  await tick();
  expect([getWake().state, mics.length]).toEqual(["elsewhere", 0]);
  closeOther();
  await tick();
  expect([getWake().state, openMics()]).toEqual(["waiting", 1]);
  toggleWake();
  await tick();
  expect(await locks.request("cm-wake", { ifAvailable: true }, (l) => l !== null)).toBe(true); // given back
});

test("case 11: switched off in the middle of a sentence sends nothing", async () => {
  toggleWake();
  await tick();
  heard = "Hai manager, cek";
  await speak(1200);
  await quiet(500);
  const last = ear!;
  toggleWake();
  for (let i = 0; i < 200; i++) last.frame(new Float32Array(512), { rms: 0.001, prob: 0 });
  await tick();
  expect([posts.filter((p) => p.url.endsWith("/messages")), openMics(), getWake().state]).toEqual([[], 0, "off"]);
});

test("the browser wants a click first: the microphone is closed until then", async () => {
  store.set(WAKE_KEY, "on");
  end!();
  ctxState = "suspended";
  end = startWake();
  await tick();
  later.shift()!(); // the browser did not let sound run
  await tick();
  expect([getWake().state, openMics()]).toEqual(["click", 0]);
  ctxState = "running";
  openTabAudioNow();
  await tick();
  expect([getWake().state, openMics()]).toEqual(["waiting", 1]);
});

test("the sign's Turn off is off, also while the browser waits for that click", async () => {
  store.set(WAKE_KEY, "on");
  end!();
  ctxState = "suspended";
  end = startWake();
  await tick();
  later.shift()!();
  await tick();
  expect(getWake().state).toBe("click");
  turnOffWake();
  await tick();
  expect([getWake().on, getWake().state, openMics(), store.get(WAKE_KEY)]).toEqual([false, "off", 0, "off"]);
  turnOffWake();
  expect(getWake().on).toBe(false);
});

for (const order of ["the sound runs before the click ends", "the click ends first"] as const)
  test(`that click on the ear itself starts it, it does not switch it off: ${order}`, async () => {
    store.set(WAKE_KEY, "on");
    end!();
    ctxState = "suspended";
    end = startWake();
    await tick();
    later.shift()!();
    await tick();
    expect(getWake().state).toBe("click");
    ctxState = "running";
    openTabAudioNow();
    if (order === "the sound runs before the click ends") await tick();
    toggleWake();
    await tick();
    expect([getWake().on, getWake().state, openMics(), store.get(WAKE_KEY)]).toEqual([true, "waiting", 1, "on"]);
  });

/** His click, in a browser whose audio element opens at once. */
function openTabAudioNow(): void {
  const real = g.Audio;
  g.Audio = class { src = ""; srcObject = null; play() { return Promise.resolve(); } };
  const url = spyOn(URL, "createObjectURL").mockReturnValue("blob:silent");
  try { openTabAudio(); } finally { g.Audio = real; url.mockRestore(); }
}

/** The chat opened last, on a page without one. */
const lastChat = () => { store.set("cm-workspace-last-root", "r1"); store.set("cm-workspace-last-chat:r1", "m-last"); };
const messages = () => posts.filter((p) => p.url.endsWith("/messages")).map((p) => p.body as { uuid: string; text: string });

test("the dashboard does not answer: it says so and listens on, and the words go by themselves, once, when it is back", async () => {
  lastChat();
  downFor = 1;
  toggleWake();
  await tick();
  await call("Hai manager, cek ini");
  expect([getWake().state, getWake().to, getWake().note, unsentCalls().length]).toEqual(["sending", "m-last", null, 1]);
  await runOut(HELD_MS);
  expect(getWake()).toMatchObject({ state: "waiting", note: { kind: "held", link: "Open chat" } });
  expect(getWake().note!.text).toBe("Not sent yet, because the dashboard does not answer. Your words go out by themselves as soon as it is back.");
  await Bun.sleep(1100);
  expect(messages().map((m) => m.text)).toEqual(["Cek ini", "Cek ini"]);
  expect(new Set(messages().map((m) => m.uuid)).size).toBe(1);
  expect(getWake().note).toMatchObject({ kind: "sent", text: "The dashboard is back and your words were sent." });
  expect(unsentCalls()).toEqual([]);
  expect(loadDraft(chatDraftKey("m-last"))).toBeUndefined();
  await runOut(SENT_MS);
  expect(getWake().note).toBeNull();
});

test("switched off, his held words still go", async () => {
  lastChat();
  downFor = 1;
  toggleWake();
  await tick();
  await call("Hai manager, cek ini");
  await runOut(HELD_MS);
  toggleWake();
  expect(getWake()).toMatchObject({ on: false, note: { kind: "held" } });
  await Bun.sleep(1100);
  expect(getWake()).toMatchObject({ on: false, note: { kind: "sent" } });
});

test("a reload in between: the next page sends them under the same uuid and says that they went", async () => {
  lastChat();
  end!();
  store.set(UNSENT_KEY, JSON.stringify([{ id: "m-last", text: "Cek ini", uuid: "u-1", at: Date.now() - 60_000 }]));
  end = startWake();
  await tick(10);
  expect(messages()).toMatchObject([{ uuid: "u-1", text: "Cek ini", dictated: true, aloud: true }]);
  expect(getWake()).toMatchObject({ on: false, note: { kind: "sent" } });
  expect(unsentCalls()).toEqual([]);
});

test("words older than ten minutes are not sent without him: they wait in the box of that chat, and he is told", async () => {
  end!();
  store.set(UNSENT_KEY, JSON.stringify([{ id: "m-last", text: "Cek ini", uuid: "u-1", at: Date.now() - CALL_TRIES_MS }]));
  end = startWake();
  await tick(10);
  expect(messages()).toEqual([]);
  expect(loadDraft(chatDraftKey("m-last"))?.text).toBe("Cek ini");
  expect(getWake().note).toMatchObject({ link: "Open chat", text: "Not sent, your words are kept in the chat box. The dashboard does not answer." });
  expect(unsentCalls()).toEqual([]);
});

// The ear reads the chat he looks at (T-2782); what it does to the speakers is in wake.reads.test.ts, when it does so is here.

let shut = () => {};
/** He opens another chat in this tab. */
function open(id: string): void { shut(); shut = attachChat(id, { send: async () => true, working: () => false }); }
const settled = () => Bun.sleep(8);
/** The requests so far; forgotten after this. */
const asked = () => puts.splice(0);
const told = (key: string) => (g.window as EventTarget).dispatchEvent(Object.assign(new Event("storage"), { key }));
/** The ear on in chat A, whose speaker was off. */
async function earOn(...on: string[]): Promise<void> { speakers = new Set(on); open("A"); toggleWake(); await settled(); }

test("T-2782 case 1: the ear pressed on switches the speaker of his chat on, once; off, and it is off again", async () => {
  await earOn();
  expect([asked(), earReads("A")]).toEqual([["A on"], true]);
  toggleWake();
  await settled();
  expect([asked(), store.has(READS_KEY)]).toEqual([["A off"], false]);
});

test("T-2782 case 2: a speaker he had on himself is left alone", async () => {
  await earOn("A");
  turnOffWake();
  await settled();
  expect([asked(), [...speakers!]]).toEqual([[], ["A"]]);
});

test("T-2782 case 3: it moves along with him, and there and back at once ends with the one he looks at", async () => {
  await earOn();
  open("B");
  await settled();
  expect(asked()).toEqual(["A on", "A off soft", "B on"]);
  open("A"); open("B"); open("A");
  await settled();
  expect([...speakers!]).toEqual(["A"]);
});

test("T-2782 cases 3, 10: it follows him into another tab, and a tab that does not listen leaves it to the one that does", async () => {
  await earOn();
  asked();
  store.set(SEEN_KEY, "other-tab B");
  told(SEEN_KEY);
  await settled();
  expect(asked()).toEqual(["A off soft", "B on"]);
  const locks = fakeLocks();
  void locks.request("cm-wake", {}, () => new Promise<void>(() => undefined));
  end!();
  resetWake(env({ locks: () => locks as never }));
  end = startWake();
  await settled();
  open("C");
  await settled();
  expect([getWake().state, asked()]).toEqual(["elsewhere", []]);
});

test("T-2782 case 6: after his press on the speaker the ear listens on, nothing goes on, and a call asks for no voice, also after a reload", async () => {
  await earOn();
  await switchReplies("A", false);
  open("C");
  await settled();
  expect([getWake().state, asked()]).toEqual(["waiting", ["A on", "A off"]]);
  await sendWorkspaceMessage("C", "cek", undefined, false, false, undefined, "called");
  expect(posts.at(-1)!.body).toMatchObject({ dictated: true });
  expect(posts.at(-1)!.body).not.toHaveProperty("aloud");
  end!();
  end = startWake();
  await settled();
  expect([getWake().on, earMuted(), asked()]).toEqual([true, true, []]);
  toggleWake(); toggleWake(); // case 8
  await settled();
  expect([earMuted(), asked()]).toEqual([false, ["C on"]]);
});

test("his words that switch the speaker off count as his press", async () => {
  await earOn();
  asked();
  speakers!.clear(); // the host did it when the message came
  await sendWorkspaceMessage("A", "Mulai sekarang pakai teks saja");
  await settled();
  expect([asked(), earMuted(), getWake().on]).toEqual([["A off"], true, true]);
});

/** He is on a page without a chat and calls A with words that switch its voice off. */
async function stopFromSettings(): Promise<void> {
  await earOn();
  shut();
  speakers!.clear();
  await sendWorkspaceMessage("A", "stop suara", undefined, false, false, undefined, "called");
  await settled();
  asked();
}

test("T-2789 case 1: 'stop suara' said from another page holds: his next message there switches nothing on", async () => {
  await stopFromSettings();
  open("A");
  await sendWorkspaceMessage("A", "Lanjutkan");
  await settled();
  expect([asked(), [...speakers!], getWake().on]).toEqual([[], [], true]);
});

test("T-2789 case 2: and the next chat he opens stays off too", async () => {
  await stopFromSettings();
  open("B");
  await settled();
  expect([asked(), [...speakers!], getWake().state]).toEqual([[], [], "waiting"]);
});

test("T-2789 case 4: 'pakai teks' in a Conversation holds when it ends", async () => {
  await earOn();
  setConversationOn(true);
  speakers!.clear();
  await sendWorkspaceMessage("A", "pakai teks", undefined, false, false, undefined, true);
  setConversationOn(false); // at once: the words come before what the end switches on
  await settled();
  expect([[...speakers!], earMuted(), getWake().on]).toEqual([[], true, true]);
});

test("T-2789 case 7: what an earlier page could not switch off is tried when the app starts, also with the ear off", async () => {
  end!();
  speakers = new Set(["A"]);
  store.set(OWED_KEY, JSON.stringify([{ id: "A", soft: false }]));
  end = startWake();
  await settled();
  expect([asked(), [...speakers], store.has(OWED_KEY)]).toEqual([["A off"], [], false]);
});

test("T-2782 case 9: a page without a chat changes nothing; the next chat is read", async () => {
  await earOn();
  asked();
  shut();
  await settled();
  expect(asked()).toEqual([]);
  toggleWake();
  await settled();
  asked();
  toggleWake();
  await settled();
  expect([getWake().on, asked()]).toEqual([true, []]);
  open("B");
  await settled();
  expect(asked()).toEqual(["B on"]);
});

test("T-2782 case 10: a Conversation has the voices for itself; after it his chat is read, also when its end switched the speaker off", async () => {
  await earOn();
  asked();
  setConversationOn(true);
  open("B");
  await sendWorkspaceMessage("B", "halo", undefined, false, false, undefined, true);
  await settled();
  expect(asked()).toEqual([]);
  open("A");
  setConversationOn(false);
  void putReplies("A", false); // the loop does this right after
  await settled();
  expect([asked(), [...speakers!]]).toEqual([["A off", "A on"], ["A"]]);
  setConversationOn(true);
  toggleWake(); // off in the middle of it: its voice goes on until it ends
  await settled();
  expect(asked()).toEqual([]);
  setConversationOn(false);
  await settled();
  expect(asked()).toEqual(["A off"]);
});

test("T-2782 case 11: a call for another manager sounds, and switches no speaker", async () => {
  await earOn();
  asked();
  await sendWorkspaceMessage("S", "cek ini", undefined, false, false, undefined, "called");
  await settled();
  expect(posts.at(-1)!.body).toMatchObject({ aloud: true });
  expect([asked(), [...speakers!]]).toEqual([[], ["A"]]);
});

test("T-2782 case 12: his message brings back a speaker that went off after a long silence", async () => {
  await earOn();
  asked();
  speakers!.clear();
  await sendWorkspaceMessage("A", "Lanjutkan");
  await settled();
  expect(asked()).toEqual(["A on"]);
});

test("T-2782 case 13: a host without voice replies gets no request, and the ear works as before", async () => {
  open("A");
  toggleWake();
  await settled();
  expect([getWake().state, asked()]).toEqual(["waiting", []]);
});

test("T-2782 case 14: a refused microphone switches the ear off, and its speaker with it", async () => {
  micFails = () => Object.assign(new Error("no"), { name: "NotAllowedError" });
  await earOn();
  expect([getWake().on, [...speakers!], store.has(READS_KEY)]).toEqual([false, [], false]);
  asked();
  open("B");
  await settled();
  expect(asked()).toEqual([]);
});

test("T-2782 case 15: switched off in another tab, this one switches nothing off a second time", async () => {
  await earOn();
  asked();
  store.delete(READS_KEY); // the other tab took it and sends the one request
  store.set(WAKE_KEY, "off");
  told(READS_KEY);
  told(WAKE_KEY);
  await settled();
  expect([getWake().on, asked()]).toEqual([false, []]);
});

test("in the open chat the message itself shows that it went: the note just goes", async () => {
  let arrive = (_: boolean) => {};
  attachChat("m-open", { send: () => new Promise<boolean>((r) => { arrive = r; }), working: () => false });
  toggleWake();
  await tick();
  await call("Hai manager, cek ini");
  await runOut(HELD_MS);
  expect(getWake().note).toMatchObject({ kind: "held", href: null });
  arrive(true);
  await tick();
  expect(getWake().note).toBeNull();
});

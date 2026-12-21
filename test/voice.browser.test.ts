import { afterEach, beforeEach, expect, test } from "bun:test";
import { audioReady, claimClips, noteInput, onVoiceEvent, PREF_EVENT, resetVoiceBrowser, setBrowserVoice, type VoiceEvent } from "../src/web/lib/voice.browser.ts";

const memoryStorage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, window: g.window };
let prefEvents = 0;

beforeEach(() => {
  g.localStorage = memoryStorage();
  prefEvents = 0;
  g.window = { dispatchEvent: (e: Event) => { if (e.type === PREF_EVENT) prefEvents++; return true; } };
  resetVoiceBrowser();
});
afterEach(() => {
  resetVoiceBrowser();
  g.localStorage = saved.localStorage;
  g.window = saved.window;
});

const ev = (extra: Partial<VoiceEvent> = {}): VoiceEvent => ({ type: "voice", id: "clip-1", text: "Done.", at: 1, ...extra });
function deliver(e: VoiceEvent) {
  const queued: string[] = [];
  const toasts: string[] = [];
  onVoiceEvent(e, { visible: true, enqueue: (id) => queued.push(id), toast: (t) => toasts.push(t.id) });
  return { queued, toasts };
}

test("a claimed clip is neither queued nor toasted; the claim sees managerId", () => {
  const seen: VoiceEvent[] = [];
  claimClips((e) => { seen.push(e); return e.managerId === "m-1"; });
  expect(deliver(ev({ managerId: "m-1" }))).toEqual({ queued: [], toasts: [] });
  expect(seen[0]?.managerId).toBe("m-1");
  // not claimed (another manager): the normal path
  expect(deliver(ev({ id: "clip-2", managerId: "m-2" }))).toEqual({ queued: ["clip-2"], toasts: ["clip-2"] });
});

test("with no claim the behaviour is unchanged, with or without managerId", () => {
  expect(deliver(ev())).toEqual({ queued: ["clip-1"], toasts: ["clip-1"] });
  expect(deliver(ev({ managerId: "m-1" }))).toEqual({ queued: ["clip-1"], toasts: ["clip-1"] });
  claimClips(() => true);
  claimClips(null);
  expect(deliver(ev())).toEqual({ queued: ["clip-1"], toasts: ["clip-1"] });
});

test("an invalid event never reaches the claim", () => {
  let called = 0;
  claimClips(() => { called++; return true; });
  deliver({ type: "voice", id: 5, text: "x", at: 1 } as unknown as VoiceEvent);
  expect(called).toBe(0);
});

test("a claim makes this tab ready for sound even with the browser switch off, and tells the host at once", () => {
  setBrowserVoice(false);
  noteInput();
  expect(audioReady()).toBe(false);
  prefEvents = 0;
  claimClips(() => true);
  expect(prefEvents).toBe(1);
  expect(audioReady()).toBe(true);
  claimClips(null);
  expect(prefEvents).toBe(2);
  expect(audioReady()).toBe(false);
});

test("a claim without a click does not make sound ready", () => {
  claimClips(() => true);
  expect(audioReady()).toBe(false);
});

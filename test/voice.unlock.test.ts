import { afterEach, beforeEach, expect, test } from "bun:test";
import { audioReady, clipHeld, ClipPlayer, noteInput, PREF_EVENT, resetVoiceBrowser, setBrowserVoice } from "../src/web/lib/voice.browser.ts";
import { openTabAudio, tabAudio, tabAudioOpen } from "../src/web/lib/voice.unlock.ts";
import type { QueuedClip } from "../src/web/lib/voice.queue.ts";

/** An element as WebKit treats it: play() works only inside a gesture until it has worked once. */
let gesture = false;
class FakeAudio {
  src = "";
  srcObject: unknown = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  blessed = false;
  played: string[] = [];
  play(): Promise<void> {
    if (!this.blessed && !gesture) return Promise.reject(new DOMException("no", "NotAllowedError"));
    this.blessed = true;
    this.played.push(this.src);
    return Promise.resolve();
  }
  pause(): void {}
}
/** One click: the capture listeners call openTabAudio synchronously. */
function click(): void {
  gesture = true;
  openTabAudio();
  gesture = false;
}

const g = globalThis as Record<string, unknown>;
const saved = { Audio: g.Audio, localStorage: g.localStorage, window: g.window };
let prefEvents = 0;
beforeEach(() => {
  g.Audio = FakeAudio;
  const store = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  prefEvents = 0;
  g.window = { dispatchEvent: (e: Event) => { if (e.type === PREF_EVENT) prefEvents++; return true; } };
  resetVoiceBrowser();
});
afterEach(() => {
  resetVoiceBrowser();
  g.Audio = saved.Audio;
  g.localStorage = saved.localStorage;
  g.window = saved.window;
});

const tick = () => new Promise((r) => setTimeout(r, 5));
const element = () => tabAudio() as unknown as FakeAudio;
const clips = () => element().played.filter((s) => s.startsWith("clip:"));
function player() {
  return new ClipPlayer({ audio: tabAudio(), fetchClip: async (id) => Object.assign(new Blob([id]), { id }),
    makeUrl: (b) => `clip:${(b as Blob & { id: string }).id}`, revoke: () => undefined });
}
const at = (id: string, turn: string): QueuedClip => ({ id, turn, seq: 0, managerId: "m" });

test("sound counts as ready only once the element played in a gesture, and the host is told then", async () => {
  noteInput();
  openTabAudio(); // not a gesture the browser counts
  await tick();
  expect([audioReady(), prefEvents]).toEqual([false, 0]);
  click();
  await tick();
  expect([audioReady(), prefEvents]).toEqual([true, 1]);
});

test("after one gesture a clip that comes later plays on the same element", async () => {
  click();
  await tick();
  player().enqueue("late");
  await tick();
  expect(clips()).toEqual(["clip:late"]);
  expect(clipHeld()).toBe(false);
});

test("a refused clip is held, the ones after it wait, and the next click plays it", async () => {
  const p = player();
  p.enqueue("a");
  p.enqueue("b");
  await tick();
  expect([clips(), clipHeld()]).toEqual([[], true]);
  click();
  await tick();
  expect([clips(), clipHeld()]).toEqual([["clip:a"], false]);
  element().onended?.();
  await tick();
  expect(clips()).toEqual(["clip:a", "clip:b"]);
});

test("a newer reply replaces the held one", async () => {
  const p = player();
  p.enqueue(at("old", "t1"));
  await tick();
  p.enqueue(at("new", "t2"));
  await tick();
  click();
  await tick();
  expect(clips()).toEqual(["clip:new"]);
});

test("stop, or switching voice off, drops the held clip", async () => {
  for (const drop of [(p: ClipPlayer) => void p.stop(), () => setBrowserVoice(false)]) {
    resetVoiceBrowser();
    const p = player();
    p.enqueue("a");
    await tick();
    drop(p);
    await tick();
    expect(clipHeld()).toBe(false);
    click();
    await tick();
    expect(clips()).toEqual([]);
    p.dispose();
  }
});

test("a click while a clip is in the element leaves it alone", async () => {
  element().blessed = true; // played before the tab counted it as opened (Chrome after a reload)
  player().enqueue("a");
  await tick();
  click();
  await tick();
  expect(element().src).toBe("clip:a");
  expect(element().played).toEqual(["clip:a"]);
  expect(tabAudioOpen()).toBe(false);
});

test("a clip that fails for another reason is skipped, not held", async () => {
  let plays = 0;
  const audio = { src: "", onended: null, onerror: null, play: () => { plays++; return Promise.reject(new DOMException("bad", "NotSupportedError")); } };
  const p = new ClipPlayer({ audio, fetchClip: async () => new Blob(["x"]), makeUrl: () => "blob:x", revoke: () => undefined });
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    p.enqueue("a");
    p.enqueue("b");
    await tick();
  } finally {
    console.warn = warn;
  }
  expect([plays, clipHeld()]).toEqual([2, false]);
});

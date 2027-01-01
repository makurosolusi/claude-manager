import { afterEach, beforeEach, expect, test } from "bun:test";
import { askSpeech, audioReady, browserVoiceOn, claimClips, ClipPlayer, fetchClip, noteInput, onVoiceEvent, PREF_EVENT, resetVoiceBrowser, setBrowserVoice, soundOn, type VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { noteWritten } from "../src/web/lib/voice.called.ts";
import { resetSpeechStop } from "../src/web/lib/voice.stop.ts";
import type { QueuedClip } from "../src/web/lib/voice.queue.ts";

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
  onVoiceEvent(e, { visible: true, enqueue: (c) => queued.push(c.id), toast: (t) => toasts.push(t.id) });
  return { queued, toasts };
}

test("a streamed reply shows one toast per turn; its end frame is queued only to close the turn, never toasted", () => {
  const t = { managerId: "m-1", turn: "t-1" };
  expect(deliver(ev({ id: "s0", seq: 0, ...t }))).toEqual({ queued: ["s0"], toasts: ["s0"] });
  expect(deliver(ev({ id: "s1", seq: 1, ...t }))).toEqual({ queued: ["s1"], toasts: [] });
  expect(deliver(ev({ id: "e1", text: "", seq: 2, end: true, ...t }))).toEqual({ queued: ["e1"], toasts: [] });
  expect(deliver(ev({ id: "n0", seq: 0, managerId: "m-1", turn: "t-2" }))).toEqual({ queued: ["n0"], toasts: ["n0"] });
});

/** An audio element whose clips end as soon as they start; `played` holds the fetched ids in play order. */
function fakePlayer(fetchFor: (id: string) => Promise<Blob | null> = async (id) => new Blob([id])) {
  const fetched: string[] = [];
  const played: string[] = [];
  const audio = { src: "", onended: null as ((e: Event) => unknown) | null, onerror: null, play() { played.push(this.src); queueMicrotask(() => this.onended?.(new Event("ended"))); return Promise.resolve(); } };
  const player = new ClipPlayer({ audio, fetchClip: (id) => { fetched.push(id); return fetchFor(id); }, makeUrl: (b) => (b as Blob & { id: string }).id, revoke: () => undefined });
  return { player, fetched, played };
}
const named = (id: string) => Object.assign(new Blob([id]), { id });
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test("the player plays a turn in seq order whatever the arrival order, and never fetches the end frame", async () => {
  const p = fakePlayer(async (id) => named(id));
  const at = (id: string, seq: number, end = false): QueuedClip => ({ id, managerId: "m", turn: "t", seq, ...(end ? { end } : {}) });
  p.player.enqueue(at("c1", 1));
  p.player.enqueue(at("c0", 0));
  p.player.enqueue(at("c2", 2));
  p.player.enqueue(at("end", 3, true));
  await tick();
  expect(p.played).toEqual(["c0", "c1", "c2"]);
  expect(p.fetched).not.toContain("end");
});

test("the player fetches the next clip while one plays", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const fetched: string[] = [];
  const audio = { src: "", onended: null as ((e: Event) => unknown) | null, onerror: null, async play() { await gate; queueMicrotask(() => this.onended?.(new Event("ended"))); } };
  const player = new ClipPlayer({ audio, fetchClip: async (id) => { fetched.push(id); return new Blob([id]); }, makeUrl: () => "blob:x", revoke: () => undefined });
  player.enqueue({ id: "c0", turn: "t", seq: 0 });
  await tick();
  player.enqueue({ id: "c1", turn: "t", seq: 1 });
  await tick();
  expect(fetched).toEqual(["c0", "c1"]); // c0 still playing
  release();
});

test("the player waits a moment for a missing chunk, then plays the ones after it", async () => {
  const p = fakePlayer(async (id) => named(id));
  p.player.enqueue({ id: "c1", turn: "t", seq: 1 });
  await tick();
  expect(p.played).toEqual([]);
  p.player.enqueue({ id: "end", turn: "t", seq: 2, end: true }); // the end frame says seq 0 is not coming
  await tick();
  expect(p.played).toEqual(["c1"]);
});

test("a newer turn: the clip playing finishes, the older turn's clip fetched ahead and its late clips are dropped (T-841)", async () => {
  const played: string[] = [];
  const audio = { src: "", onended: null as ((e: Event) => unknown) | null, onerror: null,
    play() { played.push(this.src); return Promise.resolve(); } };
  const finish = () => audio.onended?.(new Event("ended"));
  const player = new ClipPlayer({ audio, fetchClip: async (id) => named(id), makeUrl: (b) => (b as Blob & { id: string }).id, revoke: () => undefined });
  const at = (id: string, seq: number, turn: string, managerId = "m1"): QueuedClip => ({ id, seq, turn, managerId });
  player.enqueue(at("a0", 0, "old"));
  await tick();
  player.enqueue(at("a1", 1, "old")); // fetched while a0 plays
  player.enqueue(at("a2", 2, "old"));
  await tick();
  player.enqueue(at("b0", 0, "new", "m2")); // another manager's newer reply
  player.enqueue(at("a3", 3, "old")); // late
  await tick();
  expect(played).toEqual(["a0"]); // not cut mid-sentence
  finish();
  await tick();
  expect(played).toEqual(["a0", "b0"]);
  finish();
  await tick();
  expect(played).toEqual(["a0", "b0"]);
});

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

/** A press on Read aloud with voice switched off, and a player that takes the host's frames. */
function pressed(ids = ["m1", "m2"]) {
  resetSpeechStop();
  setBrowserVoice(false);
  askSpeech(ids);
  const p = handPlayer();
  const frame = (e: Partial<VoiceEvent>) => onVoiceEvent(ev(e), { visible: true, enqueue: (c) => p.player.enqueue(c), toast: () => undefined });
  return { ...p, frame, stopFrame: () => frame({ id: "s", text: "", end: true, stop: true }) };
}
const played = { turn: "r1", managerId: "m" };

test("switch off, Read aloud: heard to the end, other automatic clips are not, and the switch stays off", async () => {
  const p = pressed();
  p.stopFrame(); // the host stops what ran before, just before the new reading
  p.frame({ id: "c0", msgId: "m1", seq: 0, ...played });
  p.frame({ id: "other", msgId: "z", turn: "o1", seq: 0, managerId: "n" });
  p.frame({ id: "c1", msgId: "m2", seq: 1, ...played });
  p.frame({ id: "e", text: "", end: true, seq: 2, ...played });
  await tick();
  expect(soundOn()).toBe(true); // still reading
  await p.finish();
  await p.finish();
  expect(p.played).toEqual(["c0", "c1"]);
  expect([soundOn(), browserVoiceOn()]).toEqual([false, false]);
  p.frame({ id: "later", msgId: "m1", turn: "r2", seq: 0 });
  await tick();
  expect(p.played).toEqual(["c0", "c1"]);
});

test("switch off, Read aloud stopped, or the switch turned: no more sound is wanted", async () => {
  const p = pressed();
  p.frame({ id: "c0", msgId: "m1", seq: 0, ...played });
  await tick();
  p.stopFrame();
  expect(soundOn()).toBe(false);
  p.frame({ id: "c1", msgId: "m2", seq: 1, ...played });
  await tick();
  expect(p.played).toEqual(["c0"]);
  askSpeech(["m1"]);
  expect(soundOn()).toBe(true);
  setBrowserVoice(false);
  expect(soundOn()).toBe(false);
});

test("switch off: the answer of a manager he called sounds here, until he types to it or turns the switch", () => {
  setBrowserVoice(false);
  expect(deliver(ev({ id: "a", managerId: "m" })).queued).toEqual([]);
  noteWritten("m", true);
  expect(soundOn()).toBe(true);
  expect(deliver(ev({ id: "b", managerId: "m" })).queued).toEqual(["b"]);
  expect(deliver(ev({ id: "c", managerId: "other" })).queued).toEqual([]);
  expect(deliver(ev({ id: "d", managerId: "m", elsewhere: true })).queued).toEqual([]);
  noteWritten("m", false);
  expect([soundOn(), deliver(ev({ id: "e", managerId: "m" })).queued]).toEqual([false, []]);
  noteWritten("m", true);
  setBrowserVoice(false);
  expect([soundOn(), browserVoiceOn()]).toEqual([false, false]);
});

test("switch on: Read aloud changes nothing of what is heard", async () => {
  resetSpeechStop();
  askSpeech(["m1"]);
  const p = handPlayer();
  const frame = (e: Partial<VoiceEvent>) => onVoiceEvent(ev(e), { visible: true, enqueue: (c) => p.player.enqueue(c), toast: () => undefined });
  frame({ id: "c0", msgId: "z", turn: "o1", seq: 0 });
  await tick();
  expect(p.played).toEqual(["c0"]);
  expect(browserVoiceOn()).toBe(true);
});

test("a claim without a click does not make sound ready", () => {
  claimClips(() => true);
  expect(audioReady()).toBe(false);
});

/** A player whose clips end only when the test says so; `failures`: how often the request for a clip throws. */
function handPlayer(failures: Record<string, number> = {}) {
  const fetched: string[] = [];
  const played: string[] = [];
  const answers: (() => void)[] = [];
  let hold = false;
  const audio = { src: "", onended: null as ((e: Event) => unknown) | null, onerror: null, play() { played.push(this.src); return Promise.resolve(); } };
  const player = new ClipPlayer({ audio, makeUrl: (b) => (b as Blob & { id: string }).id, revoke: () => undefined,
    fetchClip: async (id) => {
      fetched.push(id);
      if (hold) await new Promise<void>((r) => { answers.push(r); });
      if ((failures[id] ?? 0) > 0) { failures[id]!--; throw new TypeError("network"); }
      return named(id);
    } });
  const finish = async () => { audio.onended?.(new Event("ended")); await tick(); };
  const say = (turn: string, n: number) => { for (let i = 0; i < n; i++) player.enqueue({ id: `${turn}${i}`, turn, seq: i }); };
  return { player, fetched, played, finish, say, holdAnswers: () => { hold = true; }, answer: async () => { for (const a of answers.splice(0)) a(); await tick(); } };
}

test("three clips are fetched ahead; the fifth only when the second has started", async () => {
  const p = handPlayer();
  p.say("c", 5);
  await tick();
  expect([p.played, p.fetched]).toEqual([["c0"], ["c0", "c1", "c2", "c3"]]);
  await p.finish();
  expect([p.played, p.fetched]).toEqual([["c0", "c1"], ["c0", "c1", "c2", "c3", "c4"]]);
  for (let i = 0; i < 4; i++) await p.finish();
  expect(p.played).toEqual(["c0", "c1", "c2", "c3", "c4"]);
});

test("a stop drops what was fetched ahead, also answers that come later", async () => {
  const p = handPlayer();
  p.holdAnswers();
  p.say("c", 4);
  await tick();
  expect([p.played, p.fetched]).toEqual([[], ["c0", "c1", "c2", "c3"]]);
  expect(p.player.stop()).toBe(true);
  await p.answer();
  expect(p.played).toEqual([]);
});

test("a newer turn while three older clips wait fetched: the playing one ends, those are dropped, the new one plays", async () => {
  const p = handPlayer();
  p.say("a", 4);
  await tick();
  p.say("b", 2);
  await tick();
  expect(p.played).toEqual(["a0"]);
  await p.finish();
  expect(p.played).toEqual(["a0", "b0"]);
  await p.finish();
  await p.finish();
  expect(p.played).toEqual(["a0", "b0", "b1"]);
});

test.each<{ times: number; heard: string[] }>([{ times: 1, heard: ["c0", "c1", "c2"] }, { times: 2, heard: ["c0", "c2"] }])(
  "a request that threw is made once more at the clip's turn to play (%o)", async ({ times, heard }) => {
    const warned: unknown[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => void warned.push(a[0]);
    try {
      const p = handPlayer({ c1: times });
      p.say("c", 3);
      await tick();
      expect(p.fetched.filter((id) => id === "c1")).toHaveLength(1);
      for (let i = 0; i < 3; i++) await p.finish();
      expect([p.played, p.fetched.filter((id) => id === "c1").length, warned.length]).toEqual([heard, 2, times - 1]);
    } finally {
      console.warn = warn;
    }
  });

test.each([
  { status: 200, says: "the clip" },
  { status: 404, says: "gone" }, // not asked for again
  { status: 500, says: "the server answered 500 for the clip" }, // thrown, so the player asks once more
])("the clip's answer $status means: $says", async ({ status, says }) => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => (String(url).includes("/clip/") ? new Response("the clip", { status }) : Response.json({ token: "t" }))) as unknown as typeof fetch;
  try {
    expect(await fetchClip("c1").then((b) => b?.text() ?? "gone", (e: Error) => e.message)).toBe(says);
  } finally {
    globalThis.fetch = real;
  }
});

test("a clip the server does not have is skipped without a second request", async () => {
  const p = fakePlayer(async (id) => (id === "gone" ? null : named(id)));
  p.player.enqueue("gone");
  p.player.enqueue("next");
  await tick();
  expect([p.played, p.fetched]).toEqual([["next"], ["gone", "next"]]);
});

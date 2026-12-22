import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { REC_MAX_MS, REC_WARN_MS, type RecActive, type RecPartQuery, type RecPartResult } from "../src/notes/notes.rec.types.ts";
import { createRecorder, REC_SAY, type RecEnv } from "../src/web/lib/rec.recorder.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";

const T0 = Date.UTC(2026, 11, 22, 7, 0);
const MIN = 60_000;
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
const ACTIVE: RecActive = { note: "note000001", project: "_global", title: "Talk", state: "recording", startedAt: "", lastAt: "", seconds: 0, nextSeg: 1 };

class FakeRecorder {
  state = "inactive";
  mimeType = "audio/webm;codecs=opus";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly id: number, private readonly broken: () => boolean) {}
  start() { if (this.broken()) throw new Error("NotSupportedError"); this.state = "recording"; }
  slice(text = "a") { if (this.state === "recording") this.ondataavailable?.({ data: new Blob([text]) }); }
  stop() {
    this.state = "inactive";
    queueMicrotask(() => { this.ondataavailable?.({ data: new Blob(["z"]) }); this.onstop?.(); });
  }
}
class FakeTrack extends EventTarget {
  muted = false;
  stopped = false;
  stop() { this.stopped = true; }
}

/** A browser on a hand-moved clock: `tick` is one second in which every running recorder delivers audio. */
function world(o: { answer?: (q: RecPartQuery) => RecPartResult } = {}) {
  let now = T0, made = 0, timers: { at: number; fn: () => void }[] = [];
  const recorders: FakeRecorder[] = [], tracks: FakeTrack[] = [];
  const w = {
    online: true, locked: false, visible: true, micBusy: false, prob: null as number | null, broken: false,
    micError: null as unknown, held: 0, awake: 0, asked: 0, ears: 0, heard: [] as string[],
    window: new EventTarget(), document: new EventTarget(), mine: null as string | null, recorders, tracks,
    now: () => now, timers: () => timers.length,
    parts: [] as (RecPartQuery & { size: number })[],
  };
  const env: RecEnv = {
    now: () => now,
    later: (fn, ms) => { const t = { at: now + ms, fn }; timers.push(t); return () => { timers = timers.filter((x) => x !== t); }; },
    unavailable: () => null,
    openMic: async () => {
      if (w.micError) throw w.micError;
      const t = new FakeTrack();
      tracks.push(t);
      return { getTracks: () => [t], getAudioTracks: () => [t] } as unknown as MediaStream;
    },
    recorder: () => { const r = new FakeRecorder(++made, () => w.broken); recorders.push(r); return r as unknown as MediaRecorder; },
    listen: () => { w.ears++; return { prob: () => w.prob, wake: () => {}, close: () => { w.ears--; } }; },
    lock: async () => { if (w.locked) return null; w.locked = true; return () => { w.locked = false; }; },
    awake: async () => { w.awake++; w.asked++; return { release: () => { w.awake--; } }; },
    micBusy: () => w.micBusy, holdMic: () => { w.held++; return () => { w.held--; }; }, visible: () => w.visible,
    window: w.window, document: w.document, remember: (note) => { w.mine = note; },
    start: async () => { w.heard.push("start"); return ACTIVE; },
    part: async (_note, q, _mime, audio) => {
      if (!w.online) throw new FilesError("POST", "/", 0, "The dashboard did not answer", "network");
      w.parts.push({ ...q, size: audio.size });
      return o.answer?.(q) ?? { ok: true, repeated: false, state: "recording", ended: null, seconds: 0 };
    },
    act: async (_note, a) => {
      if (!w.online) throw new FilesError("POST", "/", 0, "The dashboard did not answer", "network");
      w.heard.push(a);
      return { state: "recording", ended: null };
    },
  };
  const rec = createRecorder(env);
  const pass = async (ms: number) => {
    now += ms;
    for (const t of timers.filter((x) => x.at <= now)) { timers = timers.filter((x) => x !== t); t.fn(); }
    for (const r of [...recorders]) r.slice();
    await settle();
  };
  return Object.assign(w, {
    rec, pass,
    tick: async (seconds: number) => { for (let i = 0; i < seconds; i++) await pass(1000); },
    running: () => recorders.filter((r) => r.state === "recording").map((r) => r.id),
    cuts: () => w.parts.filter((p) => p.cut).map((p) => `${p.seg}:${p.cut}`),
    leave: () => { const e = new Event("beforeunload", { cancelable: true }); w.window.dispatchEvent(e); return e.defaultPrevented; },
    /** Nothing the recorder opened is still open. */
    clean: () => ({ tracks: tracks.filter((t) => !t.stopped).length, running: recorders.filter((r) => r.state !== "inactive").length, ears: w.ears, awake: w.awake, held: w.held, locked: w.locked, timers: timers.length, mine: w.mine }),
  });
}
const CLEAN = { tracks: 0, running: 0, ears: 0, awake: 0, held: 0, locked: false, timers: 0, mine: null };

let quiet: ReturnType<typeof spyOn>[];
beforeEach(() => { quiet = [spyOn(console, "warn").mockImplementation(() => {})]; });
afterEach(() => quiet.forEach((q) => q.mockRestore()));

describe("a recording", () => {
  test("sends a part every 3 s and the rest at Stop, then lets go of everything", async () => {
    const w = world();
    expect(await w.rec.start({})).toBeNull();
    expect(w.rec.snapshot()).toMatchObject({ phase: "recording", note: ACTIVE.note, title: "Talk" });
    expect(w.clean()).toMatchObject({ tracks: 1, held: 1, locked: true, awake: 1, mine: ACTIVE.note });
    await w.tick(7);
    expect(w.parts.map((p) => [p.seg, p.part, p.ms, p.size])).toEqual([[1, 1, 3000, 3], [1, 2, 6000, 3]]);
    expect(w.rec.snapshot().ms).toBe(7000);
    await w.rec.stop();
    await settle();
    expect(w.parts.at(-1)).toMatchObject({ seg: 1, part: 3, cut: "end", size: 2 });
    expect(w.heard).toEqual(["start", "finish"]);
    expect(w.rec.snapshot()).toMatchObject({ phase: "idle", ended: { note: ACTIVE.note, text: REC_SAY.saved, good: true } });
    expect(w.clean()).toEqual(CLEAN);
  });
  test("non-stop talk: at 60 s the segment is cut, and the next one already ran for a second", async () => {
    const w = world();
    w.prob = 1;
    await w.rec.start({});
    await w.tick(59);
    expect(w.running()).toEqual([1, 2]);
    await w.tick(1);
    expect(w.running()).toEqual([2]);
    await w.tick(2);
    expect(w.parts.filter((p) => p.seg === 1).at(-1)).toMatchObject({ ms: 60_000, cut: "hard" });
    expect(w.parts.find((p) => p.seg === 2)!.at).toBe(T0 + 59_000);
    expect(w.rec.snapshot().ms).toBe(62_000); // the second both recorded counts once
  });
  test("a pause in the talk after 30 s cuts there; the next recorder starts before the old one stops", async () => {
    const w = world();
    w.prob = 0.9;
    await w.rec.start({});
    await w.tick(35);
    expect(w.running()).toEqual([1]);
    w.prob = 0.01;
    await w.tick(1);
    expect(w.running()).toEqual([2]);
    expect(w.cuts()).toEqual(["1:pause"]);
    expect(w.parts.at(-1)!.ms).toBe(36_000);
  });
  test("the next recorder can't start: the old one goes on and nothing is lost", async () => {
    const w = world();
    await w.rec.start({});
    await w.tick(58);
    w.broken = true;
    await w.tick(5);
    expect(w.running()).toEqual([1]);
    w.broken = false;
    await w.tick(3);
    expect(w.cuts()).toEqual(["1:hard"]);
    expect(w.parts.filter((p) => p.seg === 1).reduce((n, p) => n + p.size, 0)).toBe(66); // 65 slices and the last piece
  });
  test("the computer slept: the segment ends where the audio ended, the next one starts on waking", async () => {
    const w = world();
    await w.rec.start({});
    await w.tick(5);
    await w.pass(18 * MIN);
    await w.tick(3);
    expect(w.parts.filter((p) => p.cut)).toMatchObject([{ seg: 1, ms: 5000, cut: "end" }]);
    expect(w.parts.at(-1)).toMatchObject({ seg: 2, at: T0 + 5000 + 18 * MIN });
    expect(w.rec.snapshot()).toMatchObject({ ms: 8000, hint: REC_SAY.slept });
  });
  test("warns 10 minutes before 3 hours and finishes itself there", async () => {
    const w = world();
    await w.rec.continue({ ...ACTIVE, seconds: (REC_WARN_MS - 5000) / 1000, nextSeg: 90 });
    await w.tick(4);
    expect(w.rec.snapshot().hint).toBeNull();
    await w.tick(2);
    expect(w.rec.snapshot().hint).toBe(REC_SAY.limitSoon);
    await w.tick((REC_MAX_MS - REC_WARN_MS) / 1000);
    expect(w.rec.snapshot()).toMatchObject({ phase: "idle", ended: { text: REC_SAY.saved } });
    expect(w.heard).toEqual(["resume", "finish"]);
    expect(w.clean()).toEqual(CLEAN);
  });
});

describe("pause, resume and continue", () => {
  test("Pause closes the segment and frees the microphone; Resume starts the next one", async () => {
    const w = world();
    await w.rec.start({});
    await w.tick(4);
    await w.rec.pause();
    expect(w.rec.snapshot()).toMatchObject({ phase: "paused", ms: 4000 });
    expect(w.clean()).toMatchObject({ tracks: 0, running: 0, ears: 0, awake: 0, locked: true });
    await w.pass(20 * MIN);
    await w.rec.resume();
    await w.tick(3);
    expect(w.heard).toEqual(["start", "pause", "resume"]);
    expect(w.cuts()).toEqual(["1:end"]);
    expect(w.parts.at(-1)).toMatchObject({ seg: 2, part: 1, ms: 3000 });
    expect(w.rec.snapshot()).toMatchObject({ phase: "recording", ms: 7000 });
  });
  test("Resume that can't record leaves the host paused too", async () => {
    const w = world();
    await w.rec.start({});
    await w.rec.pause();
    w.broken = true;
    await w.rec.resume();
    await settle();
    expect(w.rec.snapshot().phase).toBe("paused");
    expect(w.heard).toEqual(["start", "pause", "resume", "pause"]);
    expect(w.clean()).toMatchObject({ tracks: 0, ears: 0 });
  });
  test("pressing Pause and Stop quickly runs them in order, once each", async () => {
    const w = world();
    await w.rec.start({});
    await w.tick(1);
    void w.rec.pause();
    void w.rec.stop();
    void w.rec.stop();
    await settle();
    expect(w.heard).toEqual(["start", "pause", "finish"]);
    expect(w.clean()).toEqual(CLEAN);
  });
  test("Continue after a reload goes on with the next segment number and the time so far", async () => {
    const w = world();
    expect(await w.rec.continue({ ...ACTIVE, seconds: 724, nextSeg: 14 })).toBeNull();
    await w.tick(3);
    expect(w.heard).toEqual(["resume"]);
    expect(w.parts[0]).toMatchObject({ seg: 14, part: 1 });
    expect(w.rec.snapshot().ms).toBe(727_000);
  });
});

describe("the microphone", () => {
  test("unplugged: the default one takes over in a new segment", async () => {
    const w = world();
    await w.rec.start({});
    await w.tick(4);
    w.tracks[0]!.dispatchEvent(new Event("ended"));
    w.recorders[0]!.stop(); // the browser stops the recorder of a dead track by itself
    await settle();
    await w.tick(3);
    expect(w.rec.snapshot()).toMatchObject({ phase: "recording", hint: REC_SAY.switched, ms: 7000 });
    expect(w.tracks.map((t) => t.stopped)).toEqual([true, false]);
    expect(w.parts.at(-1)).toMatchObject({ seg: 2, part: 1 });
  });
  test("unplugged with no other one: pauses, says so, and Resume tries again", async () => {
    const w = world();
    await w.rec.start({});
    await w.tick(4);
    w.micError = Object.assign(new Error("gone"), { name: "NotFoundError" });
    w.tracks[0]!.dispatchEvent(new Event("ended"));
    await settle();
    expect(w.rec.snapshot()).toMatchObject({ phase: "paused", hint: REC_SAY.lost });
    expect(w.heard).toEqual(["start", "pause"]);
    expect(w.clean()).toMatchObject({ tracks: 0, running: 0, ears: 0, awake: 0 });
    await w.rec.resume();
    expect(w.rec.snapshot()).toMatchObject({ phase: "paused", hint: "No microphone was found. Plug one in, then try again." });
  });
  test("a replacement that dies at once is not replaced again and again", async () => {
    const w = world();
    await w.rec.start({});
    await w.tick(1);
    w.tracks[0]!.dispatchEvent(new Event("ended"));
    await settle();
    w.tracks[1]!.dispatchEvent(new Event("ended"));
    await settle();
    expect(w.tracks).toHaveLength(2);
    expect(w.rec.snapshot().phase).toBe("paused");
  });
  test("open but delivering nothing: warned after 5 s, until sound arrives again", async () => {
    const w = world();
    await w.rec.start({});
    await w.tick(3);
    expect(w.rec.snapshot().stalled).toBe(false);
    const r = w.recorders[0]!, slice = r.slice.bind(r);
    r.slice = () => {};
    await w.tick(5);
    expect(w.rec.snapshot().stalled).toBe(true);
    r.slice = slice;
    await w.tick(1);
    expect(w.rec.snapshot().stalled).toBe(false);
  });
  test("muted by the system: warned until it is back", async () => {
    const w = world();
    await w.rec.start({});
    const t = w.tracks[0]!;
    t.muted = true;
    t.dispatchEvent(new Event("mute"));
    expect(w.rec.snapshot().muted).toBe(true);
    t.muted = false;
    t.dispatchEvent(new Event("unmute"));
    expect(w.rec.snapshot().muted).toBe(false);
  });
});

describe("the page", () => {
  test("offline: it says so, goes on recording, warns before leaving, and sends everything later", async () => {
    const w = world();
    await w.rec.start({});
    await w.tick(4);
    expect(w.leave()).toBe(false);
    w.online = false;
    await w.tick(8);
    expect(w.rec.snapshot()).toMatchObject({ phase: "recording", problem: REC_SAY.offline });
    expect(w.leave()).toBe(true);
    await w.rec.stop();
    await settle();
    expect(w.rec.snapshot()).toMatchObject({ phase: "stopping", problem: REC_SAY.offlineEnd });
    expect(w.clean()).toMatchObject({ tracks: 0, running: 0, awake: 0, locked: true });
    w.online = true;
    w.window.dispatchEvent(new Event("online"));
    await settle();
    expect(w.parts.reduce((n, p) => n + p.size, 0)).toBe(13); // 12 slices and the last piece
    expect(w.rec.snapshot()).toMatchObject({ phase: "idle", ended: { good: true } });
    expect(w.leave()).toBe(false);
    expect(w.clean()).toEqual(CLEAN);
  });
  test("the screen lock is asked for again when the page is visible again", async () => {
    const w = world();
    await w.rec.start({});
    await settle();
    expect(w.asked).toBe(1);
    w.visible = false;
    w.document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(w.asked).toBe(1);
    w.visible = true;
    w.document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect([w.asked, w.awake]).toEqual([2, 1]);
    await w.rec.pause();
    w.document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect([w.asked, w.awake]).toEqual([2, 0]); // paused: the screen may turn off
  });
  test("ended elsewhere: it stops, and says how much is missing", async () => {
    const w = world({ answer: (q) => (q.part > 1 ? { ok: false, why: "over" } : { ok: true, repeated: false, state: "recording", ended: null, seconds: 3 }) });
    await w.rec.start({});
    await w.tick(6);
    expect(w.rec.snapshot()).toMatchObject({ phase: "idle", ended: { good: false, text: "The recording had already ended. Its last 0:03 could not be added." } });
    expect(w.clean()).toEqual(CLEAN);
  });
  test("a full disk ends it with the reason", async () => {
    const w = world({ answer: () => ({ ok: true, repeated: false, state: "writing", ended: "disk", seconds: 3 }) });
    await w.rec.start({});
    await w.tick(3);
    expect(w.rec.snapshot().ended).toMatchObject({ text: REC_SAY.disk, good: true });
    expect(w.clean()).toEqual(CLEAN);
  });
});

describe("it does not start", () => {
  test.each([
    ["another tab records", (w: ReturnType<typeof world>) => { w.locked = true; }, REC_SAY.otherTab],
    ["a conversation has the microphone", (w: ReturnType<typeof world>) => { w.micBusy = true; }, REC_SAY.busy],
    ["the microphone is blocked", (w: ReturnType<typeof world>) => { w.micError = Object.assign(new Error(), { name: "NotAllowedError" }); }, "Microphone is blocked for this page. Allow it in the address bar, then try again."],
  ])("%s: says why, and no note is made", async (_name, arrange, why) => {
    const w = world();
    arrange(w);
    expect(await w.rec.start({})).toBe(why);
    expect(w.heard).toEqual([]);
    expect({ ...w.clean(), locked: false }).toEqual(CLEAN);
    expect(w.rec.snapshot().phase).toBe("idle");
  });
  test("the browser can't record after all: the empty recording is finished, nothing stays open", async () => {
    const w = world();
    w.broken = true;
    expect(await w.rec.start({})).toBe("NotSupportedError");
    await settle();
    expect(w.heard).toEqual(["start", "finish"]);
    expect(w.clean()).toEqual(CLEAN);
  });
  test("one runs already in this tab", async () => {
    const w = world();
    await w.rec.start({});
    expect(await w.rec.start({})).toBe(REC_SAY.running);
  });
});

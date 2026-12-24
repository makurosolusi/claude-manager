// T-1169: the lag numbers: window differences, the bad rule, what the page may say, and how often they are posted.
import { expect, test } from "bun:test";
import { BAD_PER_POST, cleanBody, cleanSender, createRecorder, createReporter, diffWindow, POST_GAP_MS, readTotals, SUMMARY_MS, type StatsBody, type StatsWindow, type Totals } from "../src/web/lib/video.stats.ts";

const report = (video: object, audio: object = {}) => [
  { id: "v", type: "inbound-rtp", kind: "video", ...video },
  { id: "a", type: "inbound-rtp", kind: "audio", ...audio },
  { id: "t", type: "transport", selectedCandidatePairId: "p" },
  { id: "p", type: "candidate-pair", currentRoundTripTime: 0.04, localCandidateId: "l", remoteCandidateId: "r" },
  { id: "l", type: "local-candidate", candidateType: "host", address: "10.1.2.3" },
  { id: "r", type: "remote-candidate", candidateType: "srflx", address: "203.0.113.9" },
];
const TAB = { gapMs: 0, lateMs: 0, hidden: false, changed: false, idle: false };
const FIRST = readTotals(report({ framesDecoded: 100, freezeCount: 1, totalFreezesDuration: 1, packetsLost: 5, jitterBufferDelay: 1, jitterBufferEmittedCount: 10, bytesReceived: 1000 }, { concealedSamples: 100, totalSamplesReceived: 1000 }), 0);
const next = (video: object = {}, audio: object = {}): Totals =>
  readTotals(report({ framesDecoded: 250, freezeCount: 1, totalFreezesDuration: 1, packetsLost: 8, jitter: 0.012, jitterBufferDelay: 3, jitterBufferEmittedCount: 30, bytesReceived: 626_000, frameWidth: 720, frameHeight: 1280, ...video }, { concealedSamples: 100, totalSamplesReceived: 2000, ...audio }), 5000);

test("a window holds what changed between two readings, and the pair by kind only", () => {
  const { window } = diffWindow(FIRST, next(), TAB, null);
  expect(window.state).toBe("ok");
  expect(window.video).toMatchObject({ decoded: 150, freezes: 0, lost: 3, jitterMs: 12, bufferMs: 100, w: 720, h: 1280, kbps: 1000 });
  expect(window.audio.concealedPct).toBe(0);
  expect(window.net).toEqual({ rttMs: 40, path: "srflx" });
  expect(JSON.stringify(window)).not.toMatch(/10\.1|203\.0/);
});

test("made-up sound says how much of it was silence, which cannot be heard as a pop", () => {
  const { window } = diffWindow(FIRST, next({}, { concealedSamples: 180, silentConcealedSamples: 60 }), TAB, null);
  expect(window.audio).toMatchObject({ concealedPct: 8, silentPct: 6 });
});

test("bad: a freeze, a long gap or concealed sound; a swipe, a pause or a hidden tab is only marked", () => {
  const state = (n: Totals, tab = TAB) => diffWindow(FIRST, n, tab, null).window.state;
  expect(state(next({ freezeCount: 2 }))).toBe("bad");
  expect(state(next(), { ...TAB, gapMs: 401 })).toBe("bad");
  expect(state(next(), { ...TAB, gapMs: 400 })).toBe("ok");
  expect(state(next({}, { concealedSamples: 131 }))).toBe("bad");
  expect(state(next({}, { concealedSamples: 130 }))).toBe("ok");
  for (const mark of ["changed", "idle", "hidden"] as const) {
    const made = diffWindow(FIRST, next({ freezeCount: 2 }), { ...TAB, [mark]: true }, null);
    expect([made.window.state, made.rough]).toEqual([mark, true]);
  }
});

test("the page's numbers are bounded finite numbers and a listed word, nothing else", () => {
  expect(cleanSender({ reason: "bandwidth", kbps: 100.04, w: 1e12, lateMs: -5, url: "https://x.test", encoded: "9", sent: null, encodeMs: NaN, h: Infinity })).toEqual({ reason: "bandwidth", kbps: 100, w: 10_000, lateMs: 0 });
  expect(cleanSender({ reason: "my title" })).toEqual({});
  for (const bad of [null, 4, "x", []]) expect(cleanSender(bad)).toEqual({});
});

test("a body keeps known fields only, at most twelve windows", () => {
  const { window } = diffWindow(FIRST, next(), TAB, null);
  const clean = cleanBody({ windows: Array(40).fill({ ...window, title: "secret", video: { ...window.video, src: "x" } }), agent: "x" })!;
  expect(Object.keys(clean)).toEqual(["windows"]);
  expect(clean.windows).toHaveLength(2 * BAD_PER_POST);
  expect(JSON.stringify(clean)).not.toMatch(/secret|src/);
  for (const bad of [null, {}, { windows: "x" }, { windows: [{ state: "nope", t: 1 }] }, { summary: { windows: 1 } }]) expect(cleanBody(bad)).toBeNull();
});

const win = (t: number, state: StatsWindow["state"] = "ok"): StatsWindow => ({ t, state, video: { kbps: t }, audio: {}, net: {}, tab: { hidden: false } });

test("posts: bad windows with the one before, at most one in 30 s and six bad; a summary every 5 minutes", () => {
  const posts: StatsBody[] = [];
  let now = 0;
  const reporter = createReporter(async (b) => void posts.push(b), () => now);
  reporter.add(win(1));
  reporter.add(win(2, "bad"));
  expect(posts.map((p) => p.windows!.map((w) => w.t))).toEqual([[1, 2]]);
  for (let t = 3; t <= 20; t++) {
    now += 1000;
    reporter.add(win(t, "bad"));
  }
  expect(posts).toHaveLength(1);
  now = POST_GAP_MS;
  reporter.add(win(21));
  expect(posts[1]!.windows!.map((w) => w.t)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  now = SUMMARY_MS - 1;
  reporter.add(win(22));
  expect(posts).toHaveLength(2);
  now = SUMMARY_MS;
  reporter.add(win(23));
  expect(posts[2]!.windows).toBeUndefined();
  expect(posts[2]!.summary).toMatchObject({ windows: 23, bad: 19, rough: 0, video: { kbps: 12 } });
  expect(cleanBody(posts[2])).not.toBeNull();
});

test("a post that fails is dropped: not thrown, not sent again", async () => {
  const warn = console.warn;
  console.warn = () => {};
  let tries = 0, now = 0;
  const reporter = createReporter(async () => { tries++; throw new Error("offline"); }, () => now);
  reporter.add(win(1, "bad"));
  await Bun.sleep(0);
  now = POST_GAP_MS;
  reporter.flush();
  console.warn = warn;
  expect(tries).toBe(1);
});

test("the recorder marks a swipe and a pause, and sees a gap while playing", async () => {
  const added: StatsWindow[] = [];
  const recorder = createRecorder({ add: (w: StatsWindow) => void added.push(w), flush: () => {} }, 0, 5);
  const peer = { getStats: async () => report({}) };
  const place = { playing: true, rect: {}, video: 1 };
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    recorder.place(place);
    await recorder.tick(peer);
    const step = async (ms: number) => { now += ms; await recorder.tick(peer); };
    now += 5000;
    recorder.frame();
    await recorder.tick(peer);
    recorder.sender(`{"stats":{"reason":"cpu","kbps":90}}`);
    await step(500);
    recorder.place({ ...place, video: 2 });
    await step(5000);
    recorder.place({ ...place, video: 2, playing: false });
    await step(5000);
  } finally {
    Date.now = realNow;
    recorder.close();
  }
  expect(added.map((w) => w.state)).toEqual(["idle", "bad", "changed", "idle"]);
  expect(added[1]!.tab.gapMs).toBe(500);
  expect(added[1]!.sender).toEqual({ reason: "cpu", kbps: 90 });
  expect(added[2]!.sender).toBeUndefined();
});

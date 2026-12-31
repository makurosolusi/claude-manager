import { afterEach, beforeEach, expect, test } from "bun:test";
import { createReplyOut, LOOPBACK_BITRATE, LOOPBACK_WAIT_MS } from "../src/web/lib/conversation.out.ts";
import { micReport } from "../src/web/lib/conversation.mic.ts";
import { resetMouth } from "../src/web/lib/companion.mouth.ts";

// The reply's loopback output (T-877): a fake peer connection that pairs or never does, a fake AudioContext whose analyser records where
// it is connected, and a hand-run timeout.

const g = globalThis as Record<string, unknown>;
let pairs = true;
let peers: FakePeer[] = [];
let offerGate: Promise<void> | null = null;
let paramsGate: Promise<void> | null = null;
let described = 0; // calls of setLocalDescription
const never = new Promise<void>(() => {});

class FakePeer {
  connectionState = "new";
  closed = false;
  other: FakePeer | null = null;
  params = { encodings: [{}] as { maxBitrate?: number }[] };
  onicecandidate: ((e: { candidate: unknown }) => void) | null = null;
  ontrack: ((e: { streams: unknown[]; track: unknown }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  tracks: unknown[] = [];
  constructor() { peers.push(this); if (peers.length % 2 === 0) { this.other = peers.at(-2)!; this.other.other = this; } }
  addTrack(track: unknown) { this.tracks.push(track); return { getParameters: () => this.params, setParameters: async (p: typeof this.params) => { await paramsGate; this.params = p; } }; }
  async createOffer() { await offerGate; return { type: "offer", sdp: "o" }; }
  async createAnswer() { return { type: "answer", sdp: "a" }; }
  async setLocalDescription() { described++; if (this.closed) throw new Error("the peer is closed"); }
  async setRemoteDescription(d: { type: string }) {
    if (d.type === "offer") this.ontrack?.({ streams: [{ id: "remote" }], track: this.other!.tracks[0] });
    if (d.type === "answer" && pairs) queueMicrotask(() => { const b = this.other!; b.connectionState = "connected"; b.onconnectionstatechange?.(); });
  }
  async addIceCandidate() {}
  close() { this.closed = true; this.connectionState = "closed"; }
}

class FakeNode {
  to = new Set<unknown>();
  connect(n: unknown) { this.to.add(n); return n; }
  disconnect(n: unknown) { this.to.delete(n); }
}

function fakeCtx() {
  const destination = { name: "speakers" };
  const sink = { stream: { getAudioTracks: () => [{ kind: "audio" }] } };
  const analyser = new FakeNode() as FakeNode & { fftSize?: number };
  return { destination, sink, analyser, ctx: { destination, createAnalyser: () => analyser, createMediaStreamDestination: () => sink } as unknown as AudioContext };
}

function fakeEl() {
  return { srcObject: null as unknown, playing: false, async play() { this.playing = true; }, pause() { this.playing = false; } };
}

let timers: { fn: () => void; ms: number }[] = [];
const saved = { RTCPeerConnection: g.RTCPeerConnection, setTimeout: g.setTimeout, clearTimeout: g.clearTimeout };

beforeEach(() => {
  pairs = true;
  peers = [];
  timers = [];
  offerGate = paramsGate = null;
  described = 0;
  resetMouth();
  Object.assign(g, {
    RTCPeerConnection: FakePeer,
    setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }),
    clearTimeout: (id: number) => { timers[id - 1] = { fn: () => {}, ms: -1 }; },
  });
});
afterEach(() => { Object.assign(g, saved); });

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test("a loopback that connects carries the reply: the analyser feeds the peer, not the speakers, and the element plays it", async () => {
  const f = fakeCtx();
  const el = fakeEl();
  const out = await createReplyOut(f.ctx, el as unknown as HTMLAudioElement);
  expect(out.mode).toBe("loopback");
  expect(el.srcObject).toEqual({ id: "remote" });
  expect(el.playing).toBe(true);
  expect([...f.analyser.to]).toEqual([f.sink]);
  expect(peers.map((p) => p.closed)).toEqual([false, false]);
  expect(peers[0]!.params.encodings[0]!.maxBitrate).toBe(LOOPBACK_BITRATE);
});

test("a loopback that never connects falls back to direct after the wait, with the speakers kept and both peers closed", async () => {
  pairs = false;
  const f = fakeCtx();
  const el = fakeEl();
  let mode: string | null = null;
  const pending = createReplyOut(f.ctx, el as unknown as HTMLAudioElement).then((o) => { mode = o.mode; return o; });
  await settle();
  expect(mode).toBeNull();
  const wait = timers.find((t) => t.ms === LOOPBACK_WAIT_MS);
  expect(wait).toBeDefined();
  wait!.fn();
  const out = await pending;
  expect(out.mode).toBe("direct");
  expect([...f.analyser.to]).toEqual([f.destination]);
  expect(peers.map((p) => p.closed)).toEqual([true, true]);
  expect(el.srcObject).toBeNull();
  out.close(); // harmless on direct
  expect([...f.analyser.to]).toEqual([f.destination]);
});

test("close() shuts both peers, stops the element and puts the analyser back on the speakers, once", async () => {
  const f = fakeCtx();
  const el = fakeEl();
  const out = await createReplyOut(f.ctx, el as unknown as HTMLAudioElement);
  out.close();
  expect(peers.map((p) => p.closed)).toEqual([true, true]);
  expect(el.playing).toBe(false);
  expect(el.srcObject).toBeNull();
  expect([...f.analyser.to]).toEqual([f.destination]);
  out.close();
  expect([...f.analyser.to]).toEqual([f.destination]);
});

test("closing the loopback of an ended talk leaves the element that now plays the new talk's reply", async () => {
  const el = fakeEl();
  const ended = await createReplyOut(fakeCtx().ctx, el as unknown as HTMLAudioElement);
  await createReplyOut(fakeCtx().ctx, el as unknown as HTMLAudioElement);
  const stream = el.srcObject;
  ended.close();
  expect(el.srcObject).toBe(stream);
  expect(el.playing).toBe(true);
});

/** Opens a loopback on `el` and lets the time limit pass; what it came to, null while it still waits. */
async function timedOut(el: ReturnType<typeof fakeEl>) {
  const f = fakeCtx();
  let mode: string | null = null;
  void createReplyOut(f.ctx, el as unknown as HTMLAudioElement).then((o) => { mode = o.mode; });
  await settle();
  timers.find((t) => t.ms === LOOPBACK_WAIT_MS)?.fn();
  await settle();
  return { f, mode: mode as string | null };
}

for (const step of ["createOffer", "setParameters"] as const) {
  test(`${step} that never settles: after the wait the reply goes to the speakers, with both peers closed`, async () => {
    if (step === "createOffer") offerGate = never;
    else paramsGate = never;
    const el = fakeEl();
    const { f, mode } = await timedOut(el);
    expect(mode).toBe("direct");
    expect([...f.analyser.to]).toEqual([f.destination]);
    expect(peers.map((p) => p.closed)).toEqual([true, true]);
    expect(el.playing).toBe(false);
    expect(el.srcObject).toBeNull();
  });
}

test("an offer that comes after the wait does nothing more and leaves the element to its newer user", async () => {
  let release = () => {};
  offerGate = new Promise<void>((res) => { release = res; });
  const el = fakeEl();
  const { f, mode } = await timedOut(el);
  expect(mode).toBe("direct");
  const newer = { id: "newer" };
  el.srcObject = newer;
  el.playing = true;
  release();
  await settle();
  expect(described).toBe(0);
  expect(el.srcObject).toBe(newer);
  expect(el.playing).toBe(true);
  expect([...f.analyser.to]).toEqual([f.destination]);
});

test("without RTCPeerConnection the reply stays direct", async () => {
  g.RTCPeerConnection = undefined;
  const f = fakeCtx();
  expect((await createReplyOut(f.ctx, fakeEl() as unknown as HTMLAudioElement)).mode).toBe("direct");
  expect([...f.analyser.to]).toEqual([f.destination]);
});

test("micReport reads the granted settings and the track's state", () => {
  const track = { readyState: "live", muted: true, label: "Built-in", getSettings: () => ({ echoCancellation: true, autoGainControl: false, noiseSuppression: true, sampleRate: 48000 }) };
  expect(micReport({ getAudioTracks: () => [track] } as unknown as MediaStream)).toEqual({ ec: "true", agc: false, ns: true, rate: 48000, state: "live", muted: true, label: "Built-in" });
  expect(micReport({ getAudioTracks: () => [] } as unknown as MediaStream).state).toBe("none");
});

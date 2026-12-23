// T-1169: the smooth video over the live picture. The server, the peer connection and the <video> are fakes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { layOn } from "../src/web/components/video.widget.tsx";
import { parsePlace, setVideoSound, startVideoStream, unlockVideoSound, type Shown, type StreamTiming } from "../src/web/lib/video.stream.client.ts";

const g = globalThis as Record<string, unknown>;
const NAMES = ["fetch", "RTCPeerConnection", "MediaStream", "localStorage"];
const real = NAMES.map((n) => [n, g[n]] as const);
const warn = console.warn;

const FAST: StreamTiming = { tickMs: 5, stallMs: 40, lostMs: 60, connectMs: 60, retryMs: [5, 10] };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakePeer {
  static all: FakePeer[] = [];
  connectionState = "new";
  iceGatheringState = "complete";
  closed = false;
  localDescription: unknown = null;
  ontrack: ((e: unknown) => void) | null = null;
  ondatachannel: ((e: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  onicegatheringstatechange: (() => void) | null = null;
  sent: string[] = [];
  channel = { label: "cm", readyState: "open", send: (s: string) => void this.sent.push(s), onopen: null, onmessage: null as ((e: unknown) => void) | null, onclose: null as (() => void) | null };
  constructor() { FakePeer.all.push(this); }
  async setRemoteDescription() {}
  async createAnswer() { return { type: "answer", sdp: "v=0 answer" }; }
  async setLocalDescription(d: unknown) { this.localDescription = d; }
  close() { this.closed = true; }
  /** The page's end comes up: both tracks, the channel, connected. */
  up() {
    this.connectionState = "connected";
    this.ontrack!({ track: {} });
    this.ontrack!({ track: {} });
    this.ondatachannel!({ channel: this.channel });
    this.onconnectionstatechange!();
  }
  say(m: unknown) { this.channel.onmessage!({ data: typeof m === "string" ? m : JSON.stringify(m) }); }
}

let asked: string[] = [];
let answerStatus = 200;
let refuseSound = false;
let shown: (Shown | null)[] = [];
let frame: (() => void) | null = null;
let stop: () => void = () => {};
const video = {
  muted: false, srcObject: null as unknown,
  play: async () => { if (refuseSound && !video.muted) throw Object.assign(new Error("click first"), { name: "NotAllowedError" }); },
  requestVideoFrameCallback: (cb: () => void) => { frame = cb; return 1; },
};
const PLACE = { rect: { x: 0, y: 10, w: 500, h: 800 }, page: { w: 500, h: 890 }, playing: true, title: null };

beforeEach(() => {
  asked = [];
  shown = [];
  answerStatus = 200;
  refuseSound = false;
  frame = null;
  Object.assign(video, { muted: false, srcObject: null });
  FakePeer.all = [];
  const store = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  g.RTCPeerConnection = FakePeer;
  g.MediaStream = class { addTrack() {} };
  console.warn = () => {};
  resetSession();
  g.fetch = async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ token: "t", write: true });
    asked.push(`${url} ${String(init?.body)}`);
    if (url.endsWith("/answer")) return Response.json(answerStatus === 200 ? { ok: true } : { error: "gone" }, { status: answerStatus });
    return Response.json({ offer: { type: "offer", sdp: "v=0" }, key: "k1" });
  };
});
afterEach(() => {
  stop();
  for (const [n, v] of real) g[n] = v;
  console.warn = warn;
});

async function connected(timing = FAST): Promise<FakePeer> {
  stop = startVideoStream(video as unknown as HTMLVideoElement, (s) => shown.push(s), timing);
  await wait(5);
  const peer = FakePeer.all.at(-1)!;
  peer.up();
  return peer;
}

describe("the channel is untrusted", () => {
  test("only bounded numbers get through", () => {
    expect(parsePlace(JSON.stringify(PLACE))).toEqual({ rect: PLACE.rect, page: PLACE.page, playing: true });
    expect(parsePlace(JSON.stringify({ ...PLACE, rect: { x: -9e9, y: 9e9, w: 9e9, h: 5 } }))!.rect).toEqual({ x: -500, y: 890, w: 1000, h: 5 });
    expect(parsePlace(JSON.stringify({ ...PLACE, rect: { x: "1", y: 0, w: 1, h: 1 } }))!.rect).toBeNull();
    for (const bad of [42, "{", "null", JSON.stringify({ ...PLACE, page: { w: 0, h: 1 } }), JSON.stringify({ ...PLACE, title: "x".repeat(600) })]) expect(parsePlace(bad)).toBeNull();
  });

  test("the rect is scaled to the drawn picture", () => {
    const box = { left: 10, top: 20, width: 250, height: 445 } as DOMRect;
    expect(layOn({ rect: PLACE.rect, page: PLACE.page }, box, box)).toEqual({ box: { left: 0, top: 0, width: 250, height: 445 }, video: { left: 0, top: 5, width: 250, height: 400 } });
  });
});

describe("the stream", () => {
  test("answers the offer and shows the video only once it presents pictures", async () => {
    const peer = await connected();
    peer.say(PLACE);
    expect(asked).toEqual(["/api/browser/video/stream {}", `/api/browser/video/stream/answer {"key":"k1","answer":{"type":"answer","sdp":"v=0 answer"}}`]);
    expect(shown.filter(Boolean)).toEqual([]);
    frame!();
    expect(shown.at(-1)).toEqual({ rect: PLACE.rect, page: PLACE.page });
  });

  test("hidden at once under a layer, and after a stall", async () => {
    const peer = await connected({ ...FAST, lostMs: 60_000 });
    frame!();
    peer.say(PLACE);
    await wait(110);
    frame!();
    peer.say({ ...PLACE, rect: null });
    expect(shown.at(-1)).toBeNull();
    await wait(110);
    peer.say({ ...PLACE, playing: false });
    frame!();
    expect(shown.at(-1)).not.toBeNull();
    await wait(60);
    expect(shown.at(-1)).toBeNull();
    expect(FakePeer.all).toHaveLength(1);
  });

  test("a lost connection or an old key asks again, then gives up quietly", async () => {
    const peer = await connected();
    peer.channel.onclose!();
    expect([peer.closed, shown.at(-1)]).toEqual([true, null]);
    answerStatus = 409;
    await wait(80);
    expect(FakePeer.all).toHaveLength(3);
    expect(FakePeer.all.every((p) => p.closed)).toBe(true);
  });

  test("a new connection gets longer to come up than a dropped one", async () => {
    stop = startVideoStream(video as unknown as HTMLVideoElement, (s) => shown.push(s), { ...FAST, lostMs: 20, connectMs: 150 });
    await wait(80);
    expect(FakePeer.all).toHaveLength(1);
    await wait(150);
    expect(FakePeer.all[0]!.closed).toBe(true);
  });

  test("a playing video that brings no picture gets a new stream", async () => {
    const peer = await connected();
    peer.say(PLACE);
    await wait(100);
    expect(peer.closed).toBe(true);
    expect(FakePeer.all.length).toBeGreaterThan(1);
  });

  test("closing ends the connection and nothing asks again", async () => {
    const peer = await connected();
    stop();
    await wait(30);
    expect([peer.closed, FakePeer.all.length, video.srcObject]).toEqual([true, 1, null]);
  });
});

describe("sound", () => {
  test("on by default; off is remembered and sent to every new stream", async () => {
    const peer = await connected();
    expect([video.muted, peer.sent.at(-1)]).toEqual([false, `{"sound":true}`]);
    setVideoSound(false);
    expect([video.muted, peer.sent.at(-1)]).toEqual([true, `{"sound":false}`]);
    stop();
    const next = await connected();
    expect([video.muted, next.sent.at(-1)]).toEqual([true, `{"sound":false}`]);
  });

  test("refused without a click: plays silent, and a click brings the sound", async () => {
    refuseSound = true;
    await connected();
    await wait(5);
    expect(video.muted).toBe(true);
    refuseSound = false;
    unlockVideoSound();
    expect(video.muted).toBe(false);
  });
});

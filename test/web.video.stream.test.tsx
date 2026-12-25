// T-1169: the smooth video over the live picture. The server, the peer connection and the <video> are fakes.
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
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

// A static render in an earlier file leaves the shared socket retrying; here there is no `location` for it.
beforeAll(closeManagersSocket);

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
    expect(parsePlace(JSON.stringify(PLACE))).toEqual({ rect: PLACE.rect, holes: [], page: PLACE.page, playing: true });
    expect(parsePlace(JSON.stringify({ ...PLACE, rect: { x: -9e9, y: 9e9, w: 9e9, h: 5 } }))!.rect).toEqual({ x: -500, y: 890, w: 1000, h: 5 });
    expect(parsePlace(JSON.stringify({ ...PLACE, rect: { x: "1", y: 0, w: 1, h: 1 } }))!.rect).toBeNull();
    for (const bad of [42, "{", "null", JSON.stringify({ ...PLACE, page: { w: 0, h: 1 } }), JSON.stringify({ ...PLACE, title: "x".repeat(900) })]) expect(parsePlace(bad)).toBeNull();
  });

  const holes = (list: unknown) => parsePlace(JSON.stringify({ ...PLACE, holes: list }))!.holes;

  test("holes are numbers inside the video, and a full-size layer is no hole", () => {
    expect(holes([[440, 500, 100, 40], [-9e9, 0, 9e9 + 30, 30], ["1", 2, 3, 4], [1, 2, 3], null, [10, 100, -5, 5], [0, 10, 500, 800]])).toEqual([
      { x: 440, y: 500, w: 60, h: 40 },
      { x: 0, y: 10, w: 30, h: 20 },
    ]);
    for (const bad of [undefined, "x", { length: 1 }]) expect(holes(bad)).toEqual([]);
  });

  test("no more than twelve holes, and never one over another", () => {
    expect(holes(Array.from({ length: 30 }, (_, i) => [0, 10 + i * 30, 20, 20]))).toHaveLength(12);
    expect(holes([[0, 100, 50, 50], [25, 125, 50, 50]])).toEqual([{ x: 0, y: 100, w: 75, h: 75 }]);
    // Joined they would pass for a layer: the second one is left out.
    expect(holes([[0, 10, 500, 300], [0, 300, 500, 300]])).toEqual([{ x: 0, y: 10, w: 500, h: 300 }]);
  });

  test("the rect is scaled to the drawn picture", () => {
    const box = { left: 10, top: 20, width: 250, height: 445 } as DOMRect;
    expect(layOn({ rect: PLACE.rect, holes: [], page: PLACE.page }, box, box)).toEqual({ box: { left: 0, top: 0, width: 250, height: 445 }, video: { left: 0, top: 5, width: 250, height: 400 } });
  });

  test("holes are cut out of the video's own box, scaled, with rounded corners", () => {
    const box = { left: 0, top: 0, width: 250, height: 445 } as DOMRect;
    const laid = layOn({ rect: PLACE.rect, holes: [{ x: 400, y: 410, w: 80, h: 40 }, { x: 0, y: 10, w: 8, h: 40 }], page: PLACE.page }, box, box)!;
    expect(laid.video.clipPath).toBe(
      `path(evenodd, "M0 0H250V400H0Z` +
      `M206 200H234A6 6 0 0 1 240 206V214A6 6 0 0 1 234 220H206A6 6 0 0 1 200 214V206A6 6 0 0 1 206 200Z` +
      `M2 0H2A2 2 0 0 1 4 2V18A2 2 0 0 1 2 20H2A2 2 0 0 1 0 18V2A2 2 0 0 1 2 0Z")`,
    );
  });
});

describe("the stream", () => {
  test("answers the offer and shows the video only once it presents pictures", async () => {
    const peer = await connected();
    peer.say(PLACE);
    expect(asked).toEqual(["/api/browser/video/stream {}", `/api/browser/video/stream/answer {"key":"k1","answer":{"type":"answer","sdp":"v=0 answer"}}`]);
    expect(shown.filter(Boolean)).toEqual([]);
    frame!();
    expect(shown.at(-1)).toEqual({ rect: PLACE.rect, holes: [], page: PLACE.page });
  });

  test("the answer asks for the sound as music, not as a voice call, which crackles on loud sound", async () => {
    const plain = FakePeer.prototype.createAnswer;
    const offered = ["v=0", "m=audio 9 UDP/TLS/RTP/SAVPF 111 63", "a=rtpmap:111 opus/48000/2", "a=fmtp:111 minptime=10;stereo=0;useinbandfec=1", "a=rtpmap:63 red/48000/2", "a=fmtp:63 111/111", ""].join("\r\n");
    FakePeer.prototype.createAnswer = async () => ({ type: "answer", sdp: offered });
    try {
      const peer = await connected();
      const sent = JSON.parse(asked.find((a) => a.includes("/answer "))!.split("/answer ")[1]!).answer.sdp as string;
      const wanted = offered.replace("stereo=0;useinbandfec=1", "useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=128000");
      // Both ends go by it: this tab decodes by its own description, the page encodes by the one it is sent.
      expect([sent, (peer.localDescription as { sdp: string }).sdp]).toEqual([wanted, wanted]);
    } finally {
      FakePeer.prototype.createAnswer = plain;
    }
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

  test("the page's numbers do not displace the place messages, and a failed post of lag numbers leaves the stream alone", async () => {
    let frozen = 0;
    const getStats = async () => [{ type: "inbound-rtp", kind: "video", freezeCount: frozen++ }];
    const answer = g.fetch as (url: string, init?: RequestInit) => Promise<Response>;
    let posts = 0;
    g.fetch = async (url: string, init?: RequestInit) => {
      if (!url.endsWith("/stats")) return answer(url, init);
      posts++;
      throw new Error("offline");
    };
    const peer = await connected({ ...FAST, lostMs: 60_000, statsMs: 10 });
    Object.assign(peer, { getStats });
    frame!();
    peer.say(PLACE);
    peer.say({ ...PLACE, rect: { ...PLACE.rect, y: 20 } });
    peer.say(`{"stats":{"reason":"bandwidth"}}`);
    await wait(150);
    frame!();
    expect(shown.at(-1)?.rect.y).toBe(20);
    // Every window after the pause at the start has settled is bad (a freeze); the first post goes at once.
    await wait(2_200);
    frame!();
    expect([posts, peer.closed, shown.at(-1)?.rect.y]).toEqual([1, false, 20]);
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

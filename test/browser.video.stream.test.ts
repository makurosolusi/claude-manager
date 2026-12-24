import { expect, test } from "bun:test";
import { senderScript } from "../src/browser/video.stream.ts";
import { cleanSender } from "../src/web/lib/video.stats.ts";

const track = (kind: string, name: string) => ({ kind, name, readyState: "live", enabled: true });
type Track = ReturnType<typeof track>;

/** Runs the sender in a page with one shown video, as Chrome behaves: a new source only adds tracks to its capture. */
async function page() {
  let now = 0, every = () => {}, added = (_: { track: Track }) => {};
  const tracks: Track[] = [track("video", "v1"), track("audio", "a1")];
  const replaced: string[] = [], sent: string[] = [];
  let packets = 0;
  const video = {
    readyState: 4, paused: false, ended: false, videoWidth: 270, videoHeight: 480, muted: false, volume: 1,
    getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, right: 270, bottom: 480, width: 270, height: 480 }),
    addEventListener() {},
    captureStream: () => ({ getTracks: () => [...tracks], addEventListener: (_: string, fn: typeof added) => void (added = fn) }),
  };
  class Peer {
    iceGatheringState = "complete";
    localDescription = { type: "offer", sdp: "v=0" };
    createDataChannel() { return { readyState: "open", send: (s: string) => void sent.push(s) }; }
    addTransceiver() { return { sender: { replaceTrack: async (t: Track) => void replaced.push(t.name) } }; }
    async createOffer() { return {}; }
    async setLocalDescription() {}
    addEventListener() {}
    async getStats() {
      // 40 packets a second: 80 % of real time.
      packets += 200;
      return [{ type: "outbound-rtp", kind: "audio", timestamp: now, packetsSent: packets }];
    }
  }
  const run = new Function("window", "document", "RTCPeerConnection", "setInterval", "performance", "innerWidth", "innerHeight", `return ${senderScript("k")}`);
  await run({}, { querySelectorAll: () => [video], elementFromPoint: () => null }, Peer, (fn: () => void) => void (every = fn), { now: () => now }, 500, 890);
  const ticks = async (count: number) => {
    for (let i = 0; i < count; i++) {
      now += 100;
      every();
      await Bun.sleep(0);
    }
  };
  const newSource = (kind: string, name: string) => {
    const next = track(kind, name);
    tracks.push(next);
    added({ track: next });
  };
  return { ticks, newSource, replaced, sent };
}

test("after the video changes only the new tracks are sent, once, though the old ones stay live", async () => {
  const p = await page();
  await p.ticks(3);
  expect(p.replaced).toEqual(["v1", "a1"]);
  p.newSource("video", "v2");
  p.newSource("audio", "a2");
  await p.ticks(10);
  expect(p.replaced).toEqual(["v1", "a1", "v2", "a2"]);
});

test("the sender says how many seconds of sound it sends per 100, and the number is kept", async () => {
  const p = await page();
  await p.ticks(100);
  const stats = p.sent.filter((s) => s.startsWith(`{"stats":`)).map((s) => JSON.parse(s).stats);
  expect(stats).toHaveLength(2);
  expect(stats[0].soundPct).toBeUndefined();
  expect(cleanSender(stats[1]).soundPct).toBe(80);
});

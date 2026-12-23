import { expect, test } from "bun:test";
import { answerScript, joinBoxes, senderScript } from "../src/browser/video.stream.ts";

test("the sender closes an earlier connection, then offers the element's own stream with the cm channel", () => {
  const script = senderScript("k-1");
  expect(() => new Function(`return ${script}`)).not.toThrow();
  expect(script.indexOf("window.cmStream?.close()")).toBeLessThan(script.indexOf("new RTCPeerConnection"));
  for (const piece of ['key: "k-1"', 'createDataChannel("cm")', "captureStream()", "replaceTrack", "elementFromPoint", "title: null", "video.muted = !sound"]) expect(script).toContain(piece);
});

test("the page reports places and states only, never a title, address or text", () => {
  expect(senderScript("k")).not.toMatch(/document\.title|location|currentSrc|innerText|textContent|\.src\b/);
});

test("the sender reports its own numbers at most once every 5 s, as differences", async () => {
  let now = 0, every = () => {};
  const sent: string[] = [];
  let encoded = 0;
  class Peer {
    iceGatheringState = "complete";
    localDescription = { type: "offer", sdp: "v=0" };
    createDataChannel() { return { readyState: "open", send: (s: string) => void sent.push(s) }; }
    addTransceiver() { return { sender: {} }; }
    async createOffer() { return {}; }
    async setLocalDescription() {}
    addEventListener() {}
    async getStats() {
      encoded += 150;
      return [
        { type: "outbound-rtp", kind: "video", qualityLimitationReason: "bandwidth", targetBitrate: 100_000, framesEncoded: encoded, framesSent: encoded, totalEncodeTime: encoded / 100, frameWidth: 270, frameHeight: 480 },
      ];
    }
  }
  const run = new Function("window", "document", "RTCPeerConnection", "setInterval", "performance", "innerWidth", "innerHeight", `return ${senderScript("k")}`);
  await run({}, { querySelectorAll: () => [] }, Peer, (fn: () => void) => void (every = fn), { now: () => now }, 500, 890);
  for (now = 100; now <= 10_000; now += now === 7_000 ? 400 : 100) {
    every();
    await Bun.sleep(0);
  }
  const stats = sent.filter((s) => s.startsWith(`{"stats":`)).map((s) => JSON.parse(s).stats);
  expect(stats).toHaveLength(2);
  expect(stats[1]).toEqual({ reason: "bandwidth", kbps: 100, encoded: 150, sent: 150, encodeMs: 10, w: 270, h: 480, lateMs: 300 });
});

test("boxes close to each other become one, unless that one would be too big", () => {
  const a = { x: 0, y: 0, w: 10, h: 10 }, b = { x: 0, y: 30, w: 10, h: 10 }, between = { x: 0, y: 14, w: 10, h: 12 };
  expect(joinBoxes([a, b], 6, 1_000)).toEqual([a, b]);
  expect(joinBoxes([a, b, between], 6, 1_000)).toEqual([{ x: 0, y: 0, w: 10, h: 40 }]);
  expect(joinBoxes([a, between], 6, 200)).toEqual([a, between]);
});

test("the sender carries its own box joining and looks for what lies over the video at most twice a second", () => {
  const script = senderScript("k");
  const join = new Function(`return (${script.match(/const joinBoxes = ([\s\S]*?);\n  \/\/ What he could see/)![1]})`)() as typeof joinBoxes;
  expect(join([{ x: 0, y: 0, w: 4, h: 4 }, { x: 5, y: 0, w: 4, h: 4 }], 2, 100)).toEqual([{ x: 0, y: 0, w: 9, h: 4 }]);
  expect(script).toContain("elementsFromPoint");
  expect(script).toContain("Date.now() - holedAt >= 500");
});

test("the box joining still works as source text after a minified build", async () => {
  const built = await Bun.build({ entrypoints: [`${import.meta.dir}/../src/browser/video.stream.ts`], minify: true });
  const source = await built.outputs[0]!.text();
  const min = (await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`)) as { senderScript: typeof senderScript };
  const join = new Function(`return (${min.senderScript("k").match(/const joinBoxes = ([\s\S]*?);\n  \/\/ What he could see/)![1]})`)() as typeof joinBoxes;
  expect(join([{ x: 0, y: 0, w: 4, h: 4 }, { x: 5, y: 0, w: 4, h: 4 }], 2, 100)).toEqual([{ x: 0, y: 0, w: 9, h: 4 }]);
});

test("the answer is applied only to the connection it names, and its text cannot leave its string", () => {
  const script = answerScript("k-1", 'v=0\r\n"});alert(1)//');
  expect(script).toContain('window.cmStream?.key !== "k-1"');
  expect(script).toContain(JSON.stringify({ type: "answer", sdp: 'v=0\r\n"});alert(1)//' }));
  expect(() => new Function(`return ${script}`)).not.toThrow();
});

import { expect, test } from "bun:test";
import { answerScript, senderScript } from "../src/browser/video.stream.ts";

test("the sender closes an earlier connection, then offers the element's own stream with the cm channel", () => {
  const script = senderScript("k-1");
  expect(() => new Function(`return ${script}`)).not.toThrow();
  expect(script.indexOf("window.cmStream?.close()")).toBeLessThan(script.indexOf("new RTCPeerConnection"));
  for (const piece of ['key: "k-1"', 'createDataChannel("cm")', "captureStream()", "replaceTrack", "elementFromPoint", "title: null", "video.muted = !sound"]) expect(script).toContain(piece);
});

test("the page reports places and states only, never a title, address or text", () => {
  expect(senderScript("k")).not.toMatch(/document\.title|location|currentSrc|innerText|textContent|\.src\b/);
});

test("the answer is applied only to the connection it names, and its text cannot leave its string", () => {
  const script = answerScript("k-1", 'v=0\r\n"});alert(1)//');
  expect(script).toContain('window.cmStream?.key !== "k-1"');
  expect(script).toContain(JSON.stringify({ type: "answer", sdp: 'v=0\r\n"});alert(1)//' }));
  expect(() => new Function(`return ${script}`)).not.toThrow();
});

import { expect, test } from "bun:test";
import { captureChromeArgs, startSignal } from "../src/browser/video.stream.ts";

test("the capture flags pick the tab by title and let pages start sound", () => {
  expect(captureChromeArgs("TikTok")).toEqual(["--auto-select-tab-capture-source-by-title=TikTok", "--autoplay-policy=no-user-gesture-required"]);
});

test("the signal server hands a posted description to the other side, on loopback only", async () => {
  const signal = startSignal();
  try {
    expect(signal.url).toStartWith("http://127.0.0.1:");
    expect((await fetch(`${signal.url}/signal/offer`)).status).toBe(204);
    await fetch(`${signal.url}/signal/offer`, { method: "POST", body: '{"type":"offer"}' });
    expect(await (await fetch(`${signal.url}/signal/offer`)).json()).toEqual({ type: "offer" });
    signal.reset();
    expect((await fetch(`${signal.url}/signal/offer`)).status).toBe(204);
    expect((await fetch(`${signal.url}/other`)).status).toBe(404);
  } finally {
    signal.stop();
  }
});

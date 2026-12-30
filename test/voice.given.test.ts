import { beforeEach, expect, test } from "bun:test";
import type { VoiceFrame } from "../src/server/managers.types.ts";
import { clipQueued, clipState, onClipState, resetGiven, takeClip } from "../src/web/lib/voice.given.ts";

// What this page tells the server about the clips it was given: a clip reported as done is not given to another page any more.

let told: string[] = [];
beforeEach(() => {
  resetGiven();
  told = [];
  onClipState((f: VoiceFrame) => void told.push(`${(f as { id: string }).id} ${(f as { state: string }).state}`));
});
const queued = (id: string, turn: string, follows?: boolean) => (takeClip({ type: "voice", id, text: "", at: 1, turn, seq: 0 }), clipQueued({ id, turn, seq: 0, follows }, "tab"));

test("a newer turn that waits behind the older one leaves its clips with this page; one that replaces it is done with them (T-2345)", () => {
  queued("a0", "t1");
  clipState("a0", "start");
  queued("a1", "t1");
  queued("b0", "t2", true);
  expect(told).toEqual(["a0 start"]);
  queued("c0", "t3");
  expect(told).toEqual(["a0 start", "a1 end", "b0 end"]);
});

test("a long report waits here whole: its first clip still reports that it started and ended", () => {
  for (let i = 0; i < 400; i++) queued(`a${i}`, "t1");
  clipState("a0", "start");
  clipState("a0", "end");
  expect(told).toEqual(["a0 start", "a0 end"]);
});

import { describe, expect, test } from "bun:test";
import type { RecSegment } from "../src/notes/notes.rec.types.ts";
import { cutAfter, fmtRecTime, tracksOf } from "../src/web/lib/rec.cut.ts";

const T0 = Date.UTC(2026, 11, 22, 7, 0);
const seg = (n: number, at: number, ms: number, cut: RecSegment["cut"]): RecSegment =>
  ({ n, mime: "audio/webm;codecs=opus", at: T0 + at, ms, bytes: 100, parts: 1, closed: true, cut, state: "done", tries: 1, text: `text ${n}`, usd: 0.001 });

describe("where a segment is cut", () => {
  test("before 30 s never, however quiet", () => expect(cutAfter({ ms: 29_900, gapMs: 1000, prob: 0 })).toBeNull());
  test("from 30 s on at the first second without speech", () => {
    expect(cutAfter({ ms: 30_000, gapMs: 1000, prob: 0.9 })).toBeNull();
    expect(cutAfter({ ms: 41_000, gapMs: 1000, prob: 0.05 })).toBe("pause");
  });
  test("nobody listens for speech: only the length counts", () => {
    expect(cutAfter({ ms: 45_000, gapMs: 1000, prob: null })).toBeNull();
    expect(cutAfter({ ms: 59_000, gapMs: 1000, prob: null })).toBe("hard");
  });
  test("non-stop talk is cut one second before 60 s, so the overlap ends at 60 s", () => expect(cutAfter({ ms: 59_000, gapMs: 1000, prob: 1 })).toBe("hard"));
  test("more than 10 s without audio closes the segment, at any length", () => {
    expect(cutAfter({ ms: 2000, gapMs: 10_000, prob: 1 })).toBeNull();
    expect(cutAfter({ ms: 2000, gapMs: 10_001, prob: 1 })).toBe("gap");
  });
});

describe("the segments as one recording", () => {
  test("a forced cut repeats its last second: the next segment skips it", () => {
    const [a, b, c] = tracksOf([seg(1, 0, 60_000, "hard"), seg(2, 59_000, 40_000, "pause"), seg(3, 98_990, 10_000, "end")]);
    expect([a!.start, a!.skip, a!.ms]).toEqual([0, 0, 60_000]);
    expect([b!.start, b!.skip, b!.ms]).toEqual([60_000, 1000, 39_000]);
    expect([c!.start, c!.skip, c!.ms]).toEqual([99_000, 0, 10_000]); // cut in a pause: nothing is repeated on purpose
  });
  test("a time that was not recorded takes no time in the player", () => {
    expect(tracksOf([seg(1, 0, 30_000, "end"), seg(2, 1_110_000, 5000, "end")])[1]!.start).toBe(30_000);
  });
});

test("recorded time reads m:ss, and h:mm:ss from an hour on", () => {
  expect([0, 724_900, 3_600_000, 10_799_000].map(fmtRecTime)).toEqual(["0:00", "12:04", "1:00:00", "2:59:59"]);
});

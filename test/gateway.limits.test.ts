import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compactWindow, learnFail, learnOk, MIN_WINDOW, readLimits, smallContext, tooBig, writeLimits, type LimitsState } from "../src/gateway/gateway.limits.ts";

const H = 3_600_000;
const empty = (): LimitsState => ({ version: 1, limits: {} });

describe("learnOk / learnFail", () => {
  test("ok keeps the largest prompt and averages the real/estimated ratio", () => {
    const s = empty();
    expect(learnOk(s, "k", 10_000, 15_000, 1)).toBe(true);
    expect(s.limits.k).toMatchObject({ okTokens: 15_000, ratio: 1.5, failTokens: null });
    learnOk(s, "k", 10_000, 10_000, 2);
    expect(s.limits.k!.okTokens).toBe(15_000);
    expect(s.limits.k!.ratio).toBeCloseTo(1.35, 5);
  });

  test("a request under 10000 estimated tokens raises okTokens but never samples the ratio", () => {
    const s = empty();
    learnOk(s, "k", 5, 14, 1);
    expect(s.limits.k).toMatchObject({ okTokens: 14, ratio: null });
    learnOk(s, "k", 9_999, 30_000, 2);
    expect(s.limits.k).toMatchObject({ okTokens: 30_000, ratio: null });
  });

  test("fail points within the hour keep the smaller; an older one is replaced", () => {
    const s = empty();
    learnFail(s, "k", 120_000, 0);
    learnFail(s, "k", 180_000, H - 1);
    expect(s.limits.k).toMatchObject({ failTokens: 120_000, failAt: H - 1 });
    learnFail(s, "k", 180_000, 2 * H - 1);
    expect(s.limits.k).toMatchObject({ failTokens: 180_000, failAt: 2 * H - 1 });
    expect(tooBig(s.limits.k, 125_000, 2 * H)).toBe(false);
  });

  test("fail records the smallest real size (estimate times ratio); a bigger success clears it", () => {
    const s = empty();
    learnOk(s, "k", 10_000, 20_000, 1); // ratio 2
    learnFail(s, "k", 50_000, 2);
    expect(s.limits.k!.failTokens).toBe(100_000);
    learnFail(s, "k", 90_000, 3);
    expect(s.limits.k!.failTokens).toBe(100_000);
    learnFail(s, "k", 40_000, 4);
    expect(s.limits.k!.failTokens).toBe(80_000);
    learnOk(s, "k", 50_000, 80_000, 5);
    expect(s.limits.k!.failTokens).toBeNull();
  });

  test("a size at or below an accepted one is never stored as a fail point", () => {
    const s = empty();
    learnOk(s, "k", 82_000, 82_000, 1);
    expect(learnFail(s, "k", 27_000, 2)).toBe(false);
    expect(learnFail(s, "k", 82_000, 2)).toBe(false);
    expect(s.limits.k!.failTokens).toBeNull();
  });

  test("a success neither refreshes a fail point's time nor keeps it alive", () => {
    const s = empty();
    learnFail(s, "o1|fp|m", 180_000, 0);
    learnOk(s, "o1|fp|m", 100, 100, H - 1);
    expect(s.limits["o1|fp|m"]).toMatchObject({ failTokens: 180_000, failAt: 0 });
    expect(tooBig(s.limits["o1|fp|m"], 200_000, H)).toBe(false);
    learnOk(s, "o1|fp|m", 100, 100, 7 * 24 * H - 1);
    expect(compactWindow(s, "o1", "fp", 7 * 24 * H)).toBeNull();
  });

  test("a stored fail point without its own time, or not above an accepted size, counts nowhere and is dropped", () => {
    for (const bad of [{ okTokens: 10, failTokens: 27_000 }, { okTokens: 82_000, failTokens: 27_000, failAt: 0 }]) {
      const s: LimitsState = { version: 1, limits: { "o1|fp|m": { ...bad, ratio: 1, at: 0 } } };
      expect(tooBig(s.limits["o1|fp|m"], 90_000, 1)).toBe(false);
      expect(compactWindow(s, "o1", "fp", 1)).toBeNull();
      expect(smallContext(s, "o1", "fp", 1)).toBeNull();
      learnOk(s, "o1|fp|m", 5, 5, 2);
      expect(s.limits["o1|fp|m"]).toMatchObject({ okTokens: bad.okTokens, failTokens: null });
    }
  });

  test("nonsense numbers change nothing", () => {
    const s = empty();
    expect(learnOk(s, "k", 0, 10, 1)).toBe(false);
    expect(learnOk(s, "k", 10, NaN, 1)).toBe(false);
    expect(learnFail(s, "k", 0, 1)).toBe(false);
    expect(s.limits).toEqual({});
  });
});

describe("compactWindow", () => {
  test("85% of the smallest recent fail point of the entry, never below the floor", () => {
    const s = empty();
    learnFail(s, "o1|fp|a", 180_000, 1);
    learnFail(s, "o1|fp|b", 240_000, 1);
    learnFail(s, "o2|fp|a", 120_000, 1);
    expect(compactWindow(s, "o1", "fp", 2)).toBe(153_000);
    learnFail(s, "o3|fp|a", 50_000, 1);
    expect(compactWindow(s, "o3", "fp", 2)).toBe(MIN_WINDOW);
  });

  test("null with no fail, another token, or a fail older than 7 days", () => {
    const s = empty();
    learnOk(s, "o1|fp|a", 10, 10, 1);
    expect(compactWindow(s, "o1", "fp", 2)).toBeNull();
    learnFail(s, "o1|fp|a", 180_000, 0);
    expect(compactWindow(s, "o1", "other", 1)).toBeNull();
    expect(compactWindow(s, "o1", "fp", 7 * 24 * H - 1)).toBe(153_000);
    expect(compactWindow(s, "o1", "fp", 7 * 24 * H)).toBeNull();
  });
});

describe("tooBig", () => {
  test("only at or over the fail point, and only for 1 h", () => {
    const s = empty();
    learnOk(s, "k", 10_000, 15_000, 0); // ratio 1.5
    learnFail(s, "k", 100_000, 0); // fail at 150000
    const r = s.limits.k;
    expect(tooBig(r, 99_999, 1)).toBe(false);
    expect(tooBig(r, 100_000, 1)).toBe(true);
    expect(tooBig(r, 200_000, H - 1)).toBe(true);
    expect(tooBig(r, 200_000, H)).toBe(false);
    expect(tooBig(undefined, 2000, 1)).toBe(false);
    expect(tooBig({ okTokens: 5, failTokens: null, ratio: null, at: 0 }, 2000, 1)).toBe(false);
  });
});

describe("file", () => {
  test("round-trips; a missing or corrupt file reads as empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "limits-"));
    const path = join(dir, "connection.limits.json");
    expect(readLimits(path)).toEqual(empty());
    const s = empty();
    learnFail(s, "k", 100, 1);
    writeLimits(s, path);
    expect(readLimits(path)).toEqual(s);
    writeFileSync(path, "{ not json");
    expect(readLimits(path)).toEqual(empty());
    writeFileSync(path, JSON.stringify({ limits: [1] }));
    expect(readLimits(path)).toEqual(empty());
  });
});

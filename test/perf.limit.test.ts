import { describe, expect, test } from "bun:test";
import { bestOfRounds, CI_SPEED_TOLERANCE, percentile, SPEED_ROUNDS, speedLimit } from "./perf.limit";

const CI = { GITHUB_ACTIONS: "true" };
/** A measurement that returns these values in turn, repeating the last, and counts its rounds. */
function measured(...values: number[]) {
  const m = { rounds: 0, run: () => values[Math.min(m.rounds++, values.length - 1)]! };
  return m;
}

describe("speed limits", () => {
  test("the limit is unchanged on the owner's machine, with a named tolerance on CI", () => {
    expect(speedLimit(150, {})).toBe(150);
    expect(speedLimit(150, CI)).toBe(150 * CI_SPEED_TOLERANCE);
  });

  test("one slow round passes on a later one, which ends the measuring", async () => {
    const m = measured(231, 90, 500);
    expect(await bestOfRounds(150, m.run)).toBe(90);
    expect(m.rounds).toBe(2);
  });

  test("a doubled time fails every round, locally and on CI", async () => {
    for (const env of [{}, CI]) {
      const limit = speedLimit(150, env);
      const m = measured(2 * 150);
      expect(await bestOfRounds(limit, m.run)).toBeGreaterThan(limit);
      expect(m.rounds).toBe(SPEED_ROUNDS);
    }
  });

  test("percentile is nearest rank and leaves the samples alone", () => {
    const times = Array.from({ length: 30 }, (_, i) => 30 - i);
    expect(percentile(times, 0.95)).toBe(29);
    expect(percentile(times, 0.5)).toBe(15);
    expect(times[0]).toBe(30);
  });
});

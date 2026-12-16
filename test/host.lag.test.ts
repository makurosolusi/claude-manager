import { afterEach, describe, expect, test } from "bun:test";
import { LAG_LOG_OVER_MS, LAG_PROBE_MS, lagLine, lagProbe, markTick, resetLagForTest } from "../src/host/host.lag.ts";

afterEach(resetLagForTest);

/** A fake clock the test moves by hand. */
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

describe("event-loop lag watchdog", () => {
  test("probes that arrive on time or a little late log nothing", () => {
    const c = clock();
    const lines: string[] = [];
    const probe = lagProbe((l) => lines.push(l), c.now);
    for (let i = 0; i < 10; i++) (c.advance(LAG_PROBE_MS), probe());
    c.advance(LAG_PROBE_MS + LAG_LOG_OVER_MS); // exactly at the threshold: still quiet
    probe();
    expect(lines).toEqual([]);
  });

  test("a probe over 5 s late logs one line with the gap and the last 5 started ticks, oldest first", () => {
    const c = clock();
    const lines: string[] = [];
    const probe = lagProbe((l) => lines.push(l), c.now);
    for (const name of ["a", "b", "c", "d", "e", "f"]) markTick(name);
    c.advance(120_000);
    probe();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("blocked for 119 s");
    expect(lines[0]).toContain("b (120 s before this probe), c (120 s");
    expect(lines[0]).not.toContain("a (");
    expect(lines[0]!.indexOf("b (")).toBeLessThan(lines[0]!.indexOf("f ("));
    c.advance(LAG_PROBE_MS);
    probe(); // the next on-time probe is quiet again
    expect(lines).toHaveLength(1);
  });

  test("lagLine says when no tick was marked", () => {
    expect(lagLine(LAG_LOG_OVER_MS + 1, 5)).toContain("none marked");
    expect(lagLine(LAG_LOG_OVER_MS, 5)).toBeNull();
  });
});

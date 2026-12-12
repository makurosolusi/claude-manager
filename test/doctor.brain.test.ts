import { describe, expect, test } from "bun:test";
import { checkBrain } from "../src/commands/doctor.brain.ts";
import type { BrainView } from "../src/brain/brain.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const view = {} as BrainView; // test-only

describe("doctor brain section", () => {
  test("no brains is ok", () => {
    expect(checkBrain({ keys: () => [], globalWarning: () => null })).toEqual([{ ok: true, label: "brain: no stale or contradicting notes, pinned notes fit" }]);
  });

  test("an over-budget project warns with a Fix hint, a fitting one stays quiet", () => {
    const out = checkBrain({ keys: () => ["a", "b"], read: () => view, warnings: (() => { let n = 0; return () => (n++ === 0 ? ["Brain for a: 3 notes don't fit."] : []); })(), globalWarning: () => null });
    expect(out).toHaveLength(1);
    expect(out[0]?.ok).toBe("warn");
    expect(out[0]?.label).toContain("Brain for a");
    expect(out[0]?.label).toContain("Fix: run");
  });

  test("a read failure warns with context and a fix hint, never FAIL", () => {
    const [c] = checkBrain({ keys: () => ["p"], globalWarning: () => null, read: () => { throw new Error("boom"); } });
    expect(c?.ok).toBe("warn");
    expect(c?.label).toContain("boom");
    expect(c?.label).toContain("Fix:");
  });
});

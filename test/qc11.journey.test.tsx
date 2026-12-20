import { expect, test } from "bun:test";
import { plain } from "../src/board/journey.build.ts";
import { plainTaskTitle } from "../src/web/lib/worker.title.ts";

// QC batch 11 (main 13d5efda), T-606: checked on the journey card text. Each test fails on purpose until the product is fixed.

// FAIL: plain("T-592 Phase 2B: fix the chip title") returns "Phase 2B: fix the chip title". The journey card's step titles and its
// events use `plain`, which drops the id only; the worker chips use plainTaskTitle, which also drops the phase label (plan finding 7).
test("a journey step title drops the phase label like the worker chip title does", () => {
  const raw = "T-592 Phase 2B: fix the chip title";
  expect(plainTaskTitle(raw)).toBe("Fix the chip title");
  expect(plain(raw).toLowerCase()).not.toContain("phase 2b");
});

// FAIL: plain("Group D: journey card (T-606)") returns "Group D: journey card ()": the id goes but its brackets stay.
test("a journey title does not keep empty brackets where an id was", () => {
  expect(plain("Journey card (T-606)")).not.toContain("()");
});

import { describe, expect, test } from "bun:test";
import { isUncertain } from "../src/policy/policy.bash.ts";

const uncertain = (cmd: string) => isUncertain(cmd, new Set());

describe("isUncertain counts eval only as a command word", () => {
  test.each(["eval x", "foo; eval x", "sh -c 'eval x'", "$(eval x)", "a && eval x", "echo hi | eval x"])(
    "stays uncertain: %p",
    (cmd) => {
      expect(uncertain(cmd)).toBe(true);
    },
  );

  test.each([
    "bun test test/policy.eval.test.ts",
    "grep -n foo src/policy/policy.eval.ts",
    "cat my-eval.txt",
    "ls evaluation",
    "cat my_eval",
  ])("not uncertain: %p", (cmd) => {
    expect(uncertain(cmd)).toBe(false);
  });
});

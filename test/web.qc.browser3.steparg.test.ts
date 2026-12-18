import { expect, test } from "bun:test";
import { stepArg } from "../src/browser/browser.audit.ts";
import { stepLabel } from "../src/web/lib/browser.labels.ts";

// QC T-400 (qc-11): `browser wait --text "Nonexistent Login" --timeout 3` showed in History as
// "Waited for text 'Nonexistent Login --timeout 3000' — timed out after 3 s".
// Cause (guess): src/browser/browser.audit.ts:75-76 keeps every flag of `wait` (only --observe is dropped),
// so the timeout flag and its value are glued onto the waited-for text. Keep the locator flag and its value, drop --timeout N.
test("a wait keeps what it waited for, not its --timeout flag", () => {
  expect(stepArg("wait", ["--text", "Nonexistent Login", "--timeout", "3000"], null)).toBe("--text Nonexistent Login");
  expect(stepArg("wait", ["--url", "**/done", "--timeout", "5000", "--observe"], null)).toBe("--url **/done");
});

test("the step sentence of a timed-out wait names only the text", () => {
  const arg = stepArg("wait", ["--text", "Nonexistent Login", "--timeout", "3000"], null);
  expect(stepLabel({ verb: "wait", target: "127.0.0.1:55158", result: "error", reason: "timeout", timeoutMs: 3000, arg })).not.toContain("--timeout");
});

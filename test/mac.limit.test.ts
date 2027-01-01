import { expect, test } from "bun:test";
import { heldBack } from "../src/machine/mac.limit.ts";

const NO_SUCH_PID = 99_999_999; // test-only: above macOS's pid range
const EXEC_SETTLE_MS = 300; // test-only: the start took under 10 ms when sampled
const mac = process.platform === "darwin";

test.skipIf(!mac)("a process run as a utility is held back", async () => {
  const child = Bun.spawn(["/usr/sbin/taskpolicy", "-c", "utility", "/bin/sleep", "5"]);
  try {
    // taskpolicy becomes sleep in the same process: while it does, there may be no thread to read
    await Bun.sleep(EXEC_SETTLE_MS);
    expect(heldBack(child.pid)).toBe(true);
  } finally {
    child.kill();
    await child.exited;
  }
});

test.skipIf(!mac)("a process that is not ours, or gone, is not called held back", () => {
  expect([heldBack(1), heldBack(NO_SUCH_PID)]).toEqual([false, false]);
});

test.skipIf(mac)("other systems never say held back", () => {
  expect(heldBack(process.pid)).toBe(false);
});

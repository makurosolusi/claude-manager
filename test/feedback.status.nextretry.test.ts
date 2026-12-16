import { afterEach, beforeEach, expect, test } from "bun:test";
import { sendFeedback } from "../src/feedback/feedback.send.ts";
import { queueStatus } from "../src/feedback/feedback.status.ts";
import { setupFeedbackEnv, startFakeServer, type Fake } from "./feedback.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Regression (found by the feedback-inbox wave 1 run): with the server down, a second `feedback` call queues its report but
// flush stops at the first (older) failing item, so the new row keeps nextAt = 0. queueTimes() then answers MIN(nextAt) = 0
// and `claude-manager feedback status` prints "next retry 1970-01-01T00:00:00.000Z".

useTempHome();
let fake: Fake;
let restore = () => {};

beforeEach(() => { fake = startFakeServer(); });
afterEach(() => { fake.stop(); restore(); });

test("two reports queued while the server is down: the next retry is not before the oldest report", async () => {
  restore = setupFeedbackEnv(fake.url, {}).restore;
  fake.stop();
  await sendFeedback({ kind: "bug", title: "first while down" });
  await sendFeedback({ kind: "bug", title: "second while down" });
  const q = queueStatus();
  expect(q.waiting).toBe(2);
  expect(q.nextAt).not.toBe(0);
  expect(q.nextAt!).toBeGreaterThanOrEqual(q.oldestAt!);
});

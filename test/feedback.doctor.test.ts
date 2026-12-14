import { afterEach, beforeEach, expect, test } from "bun:test";
import { checkFeedback } from "../src/feedback/feedback.doctor.ts";
import { sendFeedback } from "../src/feedback/feedback.send.ts";
import { setupFeedbackEnv, startFakeServer, type Fake } from "./feedback.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let fake: Fake;
let restore = () => {};
const DEVICE = "device-token-value-0123456789"; // test-only
const env = (secrets: Record<string, string>) => (restore = setupFeedbackEnv(fake.url, secrets).restore);

beforeEach(() => { fake = startFakeServer(); });
afterEach(() => { fake.stop(); restore(); });

test("no token and nothing queued: one info line with the vault command", async () => {
  env({});
  expect(await checkFeedback()).toEqual([{ ok: true, label: expect.stringContaining("claude-manager secret set cm-feedback-token") }]);
});

test("reports waiting without a token: a warning with its fix", async () => {
  env({});
  await sendFeedback({ kind: "bug", title: "x" });
  const [c] = await checkFeedback();
  expect(c!.ok).toBe("warn");
  expect(c!.label).toContain("1 report waiting, no-token");
  expect(c!.label).toContain('Fix: run "claude-manager secret set cm-feedback-token"');
});

test("a 401 warns with the server-env fix and never names the token", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.status = 401;
  await sendFeedback({ kind: "bug", title: "x" });
  const [c] = await checkFeedback();
  expect(c).toMatchObject({ ok: "warn" });
  expect(c!.label).toContain("unauthorized");
  expect(c!.label).toContain("Settings › Feedback");
  expect(c!.label).not.toContain(DEVICE);
});

test("an unreachable server warns with the URL fix", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.stop();
  await sendFeedback({ kind: "bug", title: "x" });
  const [c] = await checkFeedback();
  expect(c).toMatchObject({ ok: "warn" });
  expect(c!.label).toContain("unreachable");
  expect(c!.label).toContain("server URL");
});

test("silent when the token is set and the queue is empty", async () => {
  env({ "cm-feedback-token": DEVICE });
  await sendFeedback({ kind: "bug", title: "x" });
  expect(await checkFeedback()).toEqual([]);
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { checkFeedback } from "../src/feedback/feedback.doctor.ts";
import { sendFeedback } from "../src/feedback/feedback.send.ts";
import { setupFeedbackEnv, startFakeServer, type Fake } from "./feedback.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let fake: Fake;
let restore = () => {};
const env = (secrets: Record<string, string>) => (restore = setupFeedbackEnv(fake.url, secrets).restore);

beforeEach(() => { fake = startFakeServer(); });
afterEach(() => { fake.stop(); restore(); });

test("no token and nothing queued: no line at all", async () => {
  env({});
  expect(await checkFeedback()).toEqual([]);
});

test("a send without any token works and doctor stays quiet", async () => {
  env({});
  expect(await sendFeedback({ kind: "bug", title: "x" })).toMatchObject({ sent: 1, pending: 0 });
  expect(await checkFeedback()).toEqual([]);
});

test("a paused server (503 + Retry-After) warns that nothing is needed and names no token", async () => {
  env({});
  fake.status = 503;
  fake.retryAfter = "3600";
  await sendFeedback({ kind: "bug", title: "x" });
  const [c] = await checkFeedback();
  expect(c).toMatchObject({ ok: "warn" });
  expect(c!.label).toContain("1 report waiting, paused");
  expect(c!.label).toContain("none needed");
  expect(c!.label.toLowerCase()).not.toContain("token");
});

test("an older server's 401 warns to update the server, not to add a token", async () => {
  env({});
  fake.status = 401;
  await sendFeedback({ kind: "bug", title: "x" });
  const [c] = await checkFeedback();
  expect(c!.label).toContain("unauthorized");
  expect(c!.label).toContain("update the server");
});

test("an unreachable server warns with the address fix", async () => {
  env({});
  fake.stop();
  await sendFeedback({ kind: "bug", title: "x" });
  const [c] = await checkFeedback();
  expect(c).toMatchObject({ ok: "warn" });
  expect(c!.label).toContain("unreachable");
  expect(c!.label).toContain("server address");
});

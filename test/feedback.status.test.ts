import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { cachePath, feedbackDir } from "../src/feedback/feedback.types.ts";
import { getMeta, openOutbox } from "../src/feedback/feedback.db.ts";
import { feedbackTick } from "../src/feedback/feedback.host.ts";
import { sendFeedback } from "../src/feedback/feedback.send.ts";
import { localView, queueStatus, readDelivered, sendNow, testFeedback } from "../src/feedback/feedback.status.ts";
import { FAKE_ADMIN, FAKE_READER, setupFeedbackEnv, startFakeServer, type Fake } from "./feedback.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let fake: Fake;
let restore = () => {};
const DEVICE = "device-token-value-0123456789"; // test-only
const readQueueStatus = async () => queueStatus();
const env = (secrets: Record<string, string>) => (restore = setupFeedbackEnv(fake.url, secrets).restore);

beforeEach(() => { fake = startFakeServer(); });
afterEach(() => { fake.stop(); restore(); });

test("a 401 keeps the report with reason unauthorized and a last error without the token", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.status = 401;
  await sendFeedback({ kind: "bug", title: "x" });
  const q = await readQueueStatus();
  expect(q).toMatchObject({ waiting: 1, reason: "unauthorized" });
  expect(q.lastError).toContain("401");
  expect(q.nextAt).toBeGreaterThan(Date.now());
  expect(JSON.stringify(q)).not.toContain(DEVICE);
});

test("a 429 is rate-limited and waits at least the server's Retry-After", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.status = 429;
  fake.retryAfter = "86400"; // a day, longer than the first backoff step
  const before = Date.now();
  await sendFeedback({ kind: "bug", title: "x" });
  const q = await readQueueStatus();
  expect(q).toMatchObject({ waiting: 1, reason: "rate-limited" });
  expect(q.lastError).toContain("retry after 86400 s");
  expect(q.nextAt!).toBeGreaterThanOrEqual(before + 86_400_000);
});

test("a stopped server gives reason unreachable", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.stop();
  await sendFeedback({ kind: "bug", title: "x" });
  expect(await readQueueStatus()).toMatchObject({ waiting: 1, reason: "unreachable" });
});

test("an unusable server URL gives reason bad-url, not unreachable, and no request is made", async () => {
  restore = setupFeedbackEnv("ftp://feedback.example.invalid", { "cm-feedback-token": DEVICE }).restore;
  await sendFeedback({ kind: "bug", title: "x" });
  const q = await readQueueStatus();
  expect(q).toMatchObject({ waiting: 1, reason: "bad-url" });
  expect(q.lastError).toContain("https");
  expect(fake.hits).toBe(0);
});

test("a 503 with Retry-After is paused: kept queued and not retried before the wait ends", async () => {
  env({});
  fake.status = 503;
  fake.retryAfter = "3600";
  const before = Date.now();
  await sendFeedback({ kind: "idea", title: "x" });
  const q = await readQueueStatus();
  expect(q).toMatchObject({ waiting: 1, reason: "paused" });
  expect(q.lastError).toContain("retry after 3600 s");
  expect(q.nextAt!).toBeGreaterThanOrEqual(before + 3_600_000);
  await feedbackTick(() => {});
  expect(fake.posts).toHaveLength(1); // the host tick respects the wait
});

test("a queue reason an older build stored (no-token) reads as none", async () => {
  env({});
  fake.status = 503;
  await sendFeedback({ kind: "idea", title: "x" });
  const db = openOutbox();
  db.run("INSERT INTO meta (key, value) VALUES ('reason', '\"no-token\"') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  db.close();
  expect((await readQueueStatus()).reason).toBeNull();
});

test("send now drains the queue, clears the reason and counts the waiting reports as delivered once", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.status = 503;
  await sendFeedback({ kind: "bug", title: "one" });
  await sendFeedback({ kind: "bug", title: "two" });
  expect((await readQueueStatus()).waiting).toBe(2);
  fake.status = 200;
  const r = await sendNow();
  expect(r).toMatchObject({ sent: 2, delivered: 2, queue: { waiting: 0, reason: null, nextAt: null } });
  expect(readDelivered()).toMatchObject({ count: 2 });
});

test("the delivered count leaves out the report just written", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.status = 503;
  await sendFeedback({ kind: "bug", title: "old" });
  fake.status = 200;
  const r = await sendFeedback({ kind: "bug", title: "new" });
  expect(r).toMatchObject({ sent: 2, delivered: 1, pending: 0 });
  expect(readDelivered()).toMatchObject({ count: 1 });
  const db = openOutbox();
  expect(getMeta(db, "reason")).toBeNull();
  db.close();
});

test("a healthy send with nothing waiting sets no delivered notice", async () => {
  env({ "cm-feedback-token": DEVICE });
  expect(await sendFeedback({ kind: "bug", title: "x" })).toMatchObject({ sent: 1, delivered: 0 });
  expect(readDelivered()).toBeNull();
});

test("the host tick logs the first-success message", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.status = 503;
  await sendFeedback({ kind: "bug", title: "x" });
  const db = openOutbox();
  db.run("UPDATE outbox SET nextAt = 0");
  db.close();
  fake.status = 200;
  const lines: string[] = [];
  await feedbackTick((l) => lines.push(l));
  expect(lines).toContain("feedback: 1 waiting report delivered");
});

test("Test: url hits /health, reader GETs /v1/me (stored reader token, else the admin one, or a pasted value)", async () => {
  env({ "cm-feedback-reader": FAKE_READER });
  expect(await testFeedback("url")).toMatchObject({ ok: true, code: "ok", status: 200 });
  expect(await testFeedback("reader")).toMatchObject({ ok: true, code: "ok", status: 200 });
  expect(await testFeedback("reader", { token: "unknown-token-0123456789" })).toMatchObject({ ok: false, code: "unauthorized", status: 401 });
  expect(await testFeedback("reader", { token: FAKE_ADMIN })).toMatchObject({ ok: true });
  expect(fake.posts).toEqual([]); // the probe stores nothing
});

test("Test: no token, unreachable and a bad URL get their own codes and never echo the token", async () => {
  env({});
  expect(await testFeedback("reader")).toMatchObject({ ok: false, code: "no-token" });
  expect(await testFeedback("url", { url: "ftp://example.com" })).toMatchObject({ code: "bad-url" });
  fake.stop();
  const r = await testFeedback("reader", { token: DEVICE });
  expect(r).toMatchObject({ ok: false, code: "unreachable" });
  expect(JSON.stringify(r)).not.toContain(DEVICE);
});

test("the local view says which token the inbox uses and lists this machine's projects, never a token", async () => {
  env({ "cm-feedback-reader": FAKE_READER });
  const v = await localView();
  expect(v).toMatchObject({ url: fake.url, reader: { set: true, via: "reader" }, isNode: false, projects: [], queue: { waiting: 0 }, delivered: null });
  expect(JSON.stringify(v)).not.toContain(FAKE_READER);
  restore();
  env({ "cm-feedback-admin": FAKE_ADMIN });
  expect((await localView()).reader).toEqual({ set: false, via: "admin" });
  restore();
  env({});
  expect((await localView()).reader).toEqual({ set: false, via: null });
});

test("newCount sums the fresh cache over all projects; none, stale or broken gives 0", async () => {
  env({ "cm-feedback-reader": FAKE_READER });
  expect((await localView()).newCount).toBe(0);
  mkdirSync(feedbackDir(), { recursive: true });
  const projects = { "a-111111": { count: 2, titles: [] }, "b-222222": { count: 3, titles: [] } };
  writeFileSync(cachePath(), JSON.stringify({ at: Date.now(), projects }));
  expect((await localView()).newCount).toBe(5);
  writeFileSync(cachePath(), JSON.stringify({ at: Date.now() - 25 * 3_600_000, projects }));
  expect((await localView()).newCount).toBe(0);
  writeFileSync(cachePath(), "{broken");
  expect((await localView()).newCount).toBe(0);
});

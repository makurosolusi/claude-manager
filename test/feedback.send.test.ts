import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, dbPath } from "../src/app.paths.ts";
import { hostDir, hostStatePath } from "../src/host/host.paths.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { openOutbox } from "../src/feedback/feedback.db.ts";
import { feedbackTick } from "../src/feedback/feedback.host.ts";
import { feedbackTools } from "../src/feedback/feedback.mcp.ts";
import { flush, sendFeedback } from "../src/feedback/feedback.send.ts";
import { setupFeedbackEnv, startFakeServer, type Fake } from "./feedback.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let fake: Fake;
let restore = () => {};
const DEVICE = "device-token-value";
const queued = () => {
  const db = openOutbox();
  try {
    return db.query<{ title: string; body: string; attempts: number }, []>("SELECT title, body, attempts FROM outbox").all();
  } finally {
    db.close();
  }
};
const env = (secrets: Record<string, string>) => (restore = setupFeedbackEnv(fake.url, secrets).restore);

beforeEach(() => { fake = startFakeServer(); });
afterEach(() => { fake.stop(); restore(); });

test("a send goes out at once with the device token, redacted, with a fingerprint", async () => {
  env({ "cm-feedback-token": DEVICE, "other-secret": "vault-value-123456" });
  const r = await sendFeedback({ kind: "bug", title: "doctor fails in /Users/zed/proj/a", body: "token vault-value-123456 leaked" });
  expect(r).toMatchObject({ sent: 1, pending: 0, noToken: false });
  const post = fake.posts[0]!;
  expect(post.auth).toBe(`Bearer ${DEVICE}`);
  expect(post.body).toMatchObject({ kind: "bug", title: "doctor fails in <path>", body: "token *** leaked" });
  expect(post.body.fingerprint).toMatch(/^[0-9a-f]{32}$/);
  expect(queued()).toEqual([]);
});

test("without a device token the item stays queued and the hint names the vault command", async () => {
  env({});
  const r = await sendFeedback({ kind: "idea", title: "add dark mode" });
  expect(r).toMatchObject({ sent: 0, pending: 1, noToken: true });
  expect(r.hint).toContain("claude-manager secret set cm-feedback-token");
  expect(fake.posts).toEqual([]);
  expect(queued().map((q) => q.title)).toEqual(["add dark mode"]);
});

test("an offline server keeps the item; the next call flushes it, and the host tick respects backoff", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.status = 503;
  const first = await sendFeedback({ kind: "bug", title: "first" });
  expect(first).toMatchObject({ sent: 0, pending: 1 });
  expect(queued()[0]!.attempts).toBe(1);
  const lines: string[] = [];
  await feedbackTick((l) => lines.push(l)); // item is in backoff: no new post
  expect(fake.posts).toHaveLength(1);
  fake.status = 200;
  const second = await sendFeedback({ kind: "idea", title: "second" });
  expect(second).toMatchObject({ sent: 2, pending: 0 });
  expect(fake.posts.map((p) => p.body.title)).toEqual(["first", "first", "second"]);
});

test("the host tick retries a due item", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.status = 503;
  await sendFeedback({ kind: "bug", title: "later" });
  fake.status = 200;
  const db = openOutbox();
  db.run("UPDATE outbox SET nextAt = 0");
  const lines: string[] = [];
  await feedbackTick((l) => lines.push(l));
  expect(await flush(db, { force: true, token: null })).toMatchObject({ pending: 0 });
  db.close();
  expect(lines.join("\n")).toContain("sent 1");
  expect(lines.join("\n")).not.toContain(DEVICE);
});

test("a server that refuses the content for good drops the item", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.status = 422;
  expect(await sendFeedback({ kind: "bug", title: "bad" })).toMatchObject({ sent: 0, dropped: 1, pending: 0 });
});

test("an unknown kind or an empty title is refused before anything is stored", async () => {
  env({ "cm-feedback-token": DEVICE });
  await expect(sendFeedback({ kind: "rant", title: "x" })).rejects.toThrow("unknown feedback kind");
  await expect(sendFeedback({ kind: "bug", title: "   " })).rejects.toThrow("title is required");
  expect(queued()).toEqual([]);
});

test("the feedback_send MCP tool queues and reports; a bad kind is a tool error", async () => {
  env({});
  const [tool] = feedbackTools({ managerId: "m1", call: async () => ({}), loadConfig: async () => ({}) as never, project: "/w/app" });
  expect(tool!.name).toBe("feedback_send");
  const bad = await tool!.handler({ kind: "nope", title: "x" });
  expect(bad.isError).toBe(true);
  const ok = await tool!.handler({ kind: "question", title: "how do I resume?", body: "in /Users/zed/p/q" });
  expect(ok.isError).not.toBe(true);
  expect(ok.content[0]!.text).toContain("waiting to be sent");
  expect(queued()[0]!.body).toBe("in <path>");
});

test("under test a non-loopback server is refused before any request, even with a device token", async () => {
  env({ "cm-feedback-token": DEVICE });
  writeFileSync(join(appDir(), "config.json"), JSON.stringify({ feedbackUrl: "https://cm-feedback.malikkurosaki.com" }));
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response("{}"); }) as unknown as typeof fetch;
  try {
    expect(await sendFeedback({ kind: "bug", title: "never leaves" })).toMatchObject({ sent: 0, pending: 1 });
    expect(calls).toBe(0);
    expect(queued()[0]!.attempts).toBe(1);
  } finally {
    globalThis.fetch = real;
  }
});

test("the guide harness seeds a dead loopback feedbackUrl, so no example can reach the real server", async () => {
  const text = await Bun.file(join(import.meta.dir, "guide.harness.ts")).text();
  expect(text).toContain('feedbackUrl: "http://127.0.0.1:9"');
  expect(text).not.toContain("malikkurosaki");
});

test("each item carries a stable clientId, the same on every retry", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.status = 503;
  await sendFeedback({ kind: "bug", title: "twice" });
  await flush(openOutbox(), { force: true });
  fake.status = 200;
  await flush(openOutbox(), { force: true });
  const ids = fake.posts.map((p) => p.body.clientId);
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(1);
  expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
});

test("names of known projects (host managers, recorded sessions) are masked as whole words", async () => {
  env({});
  mkdirSync(hostDir(), { recursive: true });
  writeFileSync(hostStatePath(), JSON.stringify({ version: 1, managers: [{ cwd: "/w/Zebra-Shop" }], pins: {} }));
  const db = new Database(dbPath(), { create: true });
  db.run("CREATE TABLE sessions (id TEXT PRIMARY KEY, project_cwd TEXT)");
  db.run("INSERT INTO sessions VALUES ('s1', '/w/orchid')");
  db.close();
  await sendFeedback({ kind: "bug", title: "zebra-shop build fails", body: "Orchid and orchids differ; orchid-x too" });
  expect(queued()[0]).toMatchObject({ title: "<project> build fails", body: "<project> and orchids differ; orchid-x too" });
});

test("a 401 or 429 keeps the item queued (retry later), unlike a refused body", async () => {
  env({ "cm-feedback-token": DEVICE });
  fake.status = 401;
  expect(await sendFeedback({ kind: "bug", title: "denied" })).toMatchObject({ sent: 0, dropped: 0, pending: 1 });
  fake.status = 429;
  expect(await sendFeedback({ kind: "bug", title: "limited" })).toMatchObject({ sent: 0, dropped: 0, pending: 2 });
  expect(queued().map((q) => q.attempts)).toEqual([2, 0]);
});

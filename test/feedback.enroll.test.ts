import { afterEach, beforeEach, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { ENROLL_UNSUPPORTED, ENV_LISTED, enrollSelf, issueTokens, NOT_ADMIN } from "../src/feedback/feedback.enroll.ts";
import { sendFeedback } from "../src/feedback/feedback.send.ts";
import { readQueueStatus } from "../src/feedback/feedback.status.ts";
import { readDeviceMap } from "../src/feedback/feedback.tokens.ts";
import { ADMIN_TOKEN_NAME, DEVICE_TOKEN_NAME } from "../src/feedback/feedback.types.ts";
import { readVaultValue } from "../src/feedback/feedback.vault.ts";
import { FAKE_ADMIN, setupFeedbackEnv, startFakeServer, type Fake } from "./feedback.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Enroll: an Admin computer gets a device token from the server (POST /v1/devices) instead of the owner editing its env.

useTempHome();
let fake: Fake;
let restore = () => {};
const env = (secrets: Record<string, string>) => (restore = setupFeedbackEnv(fake.url, secrets).restore);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as CliError);

beforeEach(() => { fake = startFakeServer(); });
afterEach(() => { fake.stop(); restore(); });

test("enrolling this computer stores its device token and sends the waiting queue at once", async () => {
  env({ [ADMIN_TOKEN_NAME]: FAKE_ADMIN });
  await sendFeedback({ kind: "bug", title: "one" });
  await sendFeedback({ kind: "idea", title: "two" });
  expect(await readQueueStatus()).toMatchObject({ waiting: 2, reason: "no-token" });
  const r = await enrollSelf("Office PC");
  expect(r).toMatchObject({ enrolled: true, sent: 2, queue: { waiting: 0, reason: null } });
  expect(fake.enrolled).toEqual(["Office-PC"]);
  const token = await readVaultValue(DEVICE_TOKEN_NAME);
  expect(token).toBe(fake.devices[0]!);
  expect((await readDeviceMap())["Office-PC"]).toBe(token!);
  expect(fake.posts.map((p) => p.auth)).toEqual([`Bearer ${token}`, `Bearer ${token}`]);
  expect(JSON.stringify(r)).not.toContain(token!);
});

test("without an admin token here nothing is asked of the server", async () => {
  env({});
  const err = await errorOf(enrollSelf("pc"));
  expect(err).toBeInstanceOf(CliError);
  expect(err!.code).toBe(NOT_ADMIN);
  expect(fake.hits).toBe(0);
  expect(await readVaultValue(DEVICE_TOKEN_NAME)).toBeNull();
});

test("a server without enrollment (404) answers enroll-unsupported; a refused admin token says so without the token", async () => {
  env({ [ADMIN_TOKEN_NAME]: FAKE_ADMIN });
  fake.enrollStatus = 404;
  expect((await errorOf(enrollSelf("pc")))!.code).toBe(ENROLL_UNSUPPORTED);
  fake.enrollStatus = 401;
  const err = await errorOf(enrollSelf("pc"));
  expect(err!.message).toContain("refused this computer's admin token (401)");
  expect(err!.message).not.toContain(FAKE_ADMIN);
  expect(await readVaultValue(DEVICE_TOKEN_NAME)).toBeNull();
});

test("issueTokens enrolls as an Admin, falls back to local tokens plus the env line on an old server, and reports other failures per device", async () => {
  env({ [ADMIN_TOKEN_NAME]: FAKE_ADMIN });
  expect(await issueTokens(["noc", "vps"], "laptop")).toEqual({ line: null, failed: {} });
  expect(fake.enrolled).toEqual(["noc", "vps"]);
  fake.enrollStatus = 404;
  const old = await issueTokens(["lab"], "laptop");
  expect(old.line).toContain(`lab:${(await readDeviceMap()).lab}`);
  fake.enrollStatus = 500;
  const broken = await issueTokens(["edge"], "laptop");
  expect(broken).toEqual({ line: null, failed: { edge: "enroll edge: the feedback server answered 500" } });
  expect(Object.hasOwn(await readDeviceMap(), "edge")).toBe(false);
});

test("a name the server env already lists (409) is reported with the server's reason, and nothing is stored", async () => {
  env({ [ADMIN_TOKEN_NAME]: FAKE_ADMIN });
  fake.enrollStatus = 409;
  const err = await errorOf(enrollSelf("phone"));
  expect([err!.code, err!.message]).toEqual([ENV_LISTED, "enroll phone: fake server answered 409"]);
  expect(await issueTokens(["phone"], "laptop")).toEqual({ line: null, failed: { phone: "enroll phone: fake server answered 409" } });
  expect(await readVaultValue(DEVICE_TOKEN_NAME)).toBeNull();
  expect(await readDeviceMap()).toEqual({});
});

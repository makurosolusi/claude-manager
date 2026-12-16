import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearToken, isTokenShape, readInboxToken, saveToken } from "../src/feedback/feedback.tokens.ts";
import { READER_TOKEN_NAME } from "../src/feedback/feedback.types.ts";
import { readVaultValue } from "../src/feedback/feedback.vault.ts";
import { HOST_ONLY_SECRETS } from "../src/secrets/secrets.names.ts";
import { setupFeedbackEnv } from "./feedback.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let restore = () => {};
const env = (secrets: Record<string, string> = {}) => (restore = setupFeedbackEnv("http://127.0.0.1:9", secrets).restore);
beforeEach(() => env());
afterEach(() => restore());

test("isTokenShape accepts the server's shape only", () => {
  expect(isTokenShape("abcdefghijklmnop")).toBe(true);
  expect(isTokenShape("short")).toBe(false);
  expect(isTokenShape(`has space ${"x".repeat(20)}`)).toBe(false);
  expect(isTokenShape(`a,b:${"x".repeat(20)}`)).toBe(false);
});

test("saveToken checks the shape, never echoes the value, trims, and clearToken removes it", async () => {
  const bad = "short secret";
  const err = await saveToken("reader", bad).catch((e: Error) => e);
  expect((err as Error).message).toContain("16 to 512");
  expect((err as Error).message).not.toContain(bad);
  await saveToken("reader", "  pasted-reader-token-0123456789  ");
  expect(await readVaultValue(READER_TOKEN_NAME)).toBe("pasted-reader-token-0123456789");
  expect(await clearToken("reader")).toBe(true);
  expect(await readVaultValue(READER_TOKEN_NAME)).toBeNull();
  expect(await clearToken("reader")).toBe(false);
});

test("the inbox uses the reader token, else the admin token, else nothing", async () => {
  expect(await readInboxToken()).toBeNull();
  restore();
  env({ "cm-feedback-admin": "admin-token-0123456789" });
  expect(await readInboxToken()).toEqual({ token: "admin-token-0123456789", via: "admin" });
  restore();
  env({ "cm-feedback-admin": "admin-token-0123456789", "cm-feedback-reader": "reader-token-0123456789" });
  expect(await readInboxToken()).toEqual({ token: "reader-token-0123456789", via: "reader" });
});

test("every feedback secret, old and new, is host-only", () => {
  expect(HOST_ONLY_SECRETS).toEqual(expect.arrayContaining(["cm-feedback-token", "cm-feedback-admin", "cm-feedback-devices", "cm-feedback-reader"]));
});

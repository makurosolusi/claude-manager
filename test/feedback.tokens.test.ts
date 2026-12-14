import { afterEach, beforeEach, expect, test } from "bun:test";
import { loadConfig as loadServerConfig } from "../feedback-server/src/config.ts";
import { deviceName, ensureDeviceTokens, generateTokens, isTokenShape, newToken, readDeviceMap, saveToken } from "../src/feedback/feedback.tokens.ts";
import { readVaultValue } from "../src/feedback/feedback.vault.ts";
import { HOST_ONLY_SECRETS } from "../src/secrets/secrets.names.ts";
import { setupFeedbackEnv } from "./feedback.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let restore = () => {};
const env = (secrets: Record<string, string> = {}) => (restore = setupFeedbackEnv("http://127.0.0.1:9", secrets).restore);
beforeEach(() => env());
afterEach(() => restore());

/** Parses `NAME=value` lines into an env record. */
const envOf = (...lines: string[]) => Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

test("a new token is 32 random bytes as base64url (43 characters), different each time", () => {
  const a = newToken();
  expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(Buffer.from(a, "base64url")).toHaveLength(32);
  expect(newToken()).not.toBe(a);
  expect(isTokenShape(a)).toBe(true);
});

test("device names are sanitised to the server's [A-Za-z0-9._-]{1,40}", () => {
  expect(deviceName("office mac")).toBe("office-mac");
  expect(deviceName("a".repeat(50))).toHaveLength(40);
  expect(() => deviceName("!!!")).toThrow("no usable characters");
});

test("Generate stores the tokens and prints lines the real server config accepts", async () => {
  const g = await generateTokens({ self: "laptop", remotes: ["office", "vps 1"], replace: false });
  expect(g.lines.admin).toMatch(/^FEEDBACK_ADMIN_TOKEN=[A-Za-z0-9_-]{43}$/);
  expect(g.lines.devices).toMatch(/^FEEDBACK_DEVICE_TOKENS=laptop:[A-Za-z0-9_-]{43},office:[A-Za-z0-9_-]{43},vps-1:[A-Za-z0-9_-]{43}$/);
  expect(g.restart).toContain("Save and restart");
  const cfg = loadServerConfig(envOf(g.lines.admin, g.lines.devices));
  expect([...cfg.devices.values()]).toEqual(["laptop", "office", "vps-1"]);
  const map = await readDeviceMap();
  expect(await readVaultValue("cm-feedback-token")).toBe(map.laptop!);
  expect(`FEEDBACK_ADMIN_TOKEN=${await readVaultValue("cm-feedback-admin")}`).toBe(g.lines.admin);
});

test("Generate refuses to replace existing tokens unless confirmed", async () => {
  await generateTokens({ self: "laptop", remotes: [], replace: false });
  const first = await readVaultValue("cm-feedback-token");
  await expect(generateTokens({ self: "laptop", remotes: [], replace: false })).rejects.toThrow("already exist");
  await generateTokens({ self: "laptop", remotes: [], replace: true });
  expect(await readVaultValue("cm-feedback-token")).not.toBe(first);
});

test("ensureDeviceTokens adds only missing devices and returns the full line only then", async () => {
  await generateTokens({ self: "laptop", remotes: ["office"], replace: false });
  expect(await ensureDeviceTokens(["office"])).toEqual({ added: [], line: null });
  const r = await ensureDeviceTokens(["office", "new box"]);
  expect(r.added).toEqual(["new-box"]);
  expect(r.line).toMatch(/^FEEDBACK_DEVICE_TOKENS=laptop:[^,]+,office:[^,]+,new-box:[A-Za-z0-9_-]{43}$/);
  expect(Object.keys(await readDeviceMap())).toEqual(["laptop", "office", "new-box"]);
});

test("two remotes that sanitise to the same device name are refused", async () => {
  await expect(generateTokens({ self: "laptop", remotes: ["a b", "a-b"], replace: false })).rejects.toThrow('two device names become "a-b"');
});

test("a remote that becomes this computer's device name is refused, so no two devices share a token", async () => {
  for (const remote of ["laptop", "laptop "]) {
    await expect(generateTokens({ self: "laptop", remotes: ["office", remote], replace: false })).rejects.toThrow(/this computer and the remote .* both become device "laptop"; rename/);
  }
  expect(await readDeviceMap()).toEqual({});
  await generateTokens({ self: "laptop", remotes: ["office"], replace: false });
  await expect(ensureDeviceTokens(["office", "laptop"], "laptop")).rejects.toThrow(/both become device "laptop"/);
});

test("saveToken checks the shape and never echoes the value", async () => {
  const bad = "short secret";
  const err = await saveToken("device", bad).catch((e: Error) => e);
  expect((err as Error).message).toContain("16 to 512");
  expect((err as Error).message).not.toContain(bad);
  await saveToken("admin", "  pasted-admin-token-0123456789  ");
  expect(await readVaultValue("cm-feedback-admin")).toBe("pasted-admin-token-0123456789");
});

test("all three feedback secrets are host-only", () => {
  expect(HOST_ONLY_SECRETS).toEqual(expect.arrayContaining(["cm-feedback-token", "cm-feedback-admin", "cm-feedback-devices"]));
});

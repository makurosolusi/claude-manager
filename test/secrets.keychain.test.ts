import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSecretStore, PROBE_NAME } from "../src/commands/doctor.secrets.ts";
import { keychain, macStore, plainFile, resetSecretStoreFallback, secretStoreStatus } from "../src/secrets/secrets.backend.ts";
import { loginKeychainPath } from "../src/secrets/secrets.keychain.ts";
import { installFakes } from "./secrets.fake.ts";
import { removeTempDir, useTempHome } from "./test.home.ts";

// Every run uses the fake `security` (test/secrets.fake.ts), whose default keychain is System, like the owner's ssh session.
const ctx = useTempHome();
const VALUE = "hunter2-Sup3r/secret"; // test-only

let fakes: ReturnType<typeof installFakes>;
let fakeDir: string;
let logged: string[];
let errSpy: ReturnType<typeof spyOn>;
const log = () => readFileSync(fakes.log, "utf8");
const fileCopy = (name: string) => join(ctx.app, "secrets", name);

beforeEach(() => {
  fakeDir = mkdtempSync(join(tmpdir(), "cm-kc-"));
  fakes = installFakes(fakeDir);
  resetSecretStoreFallback();
  logged = [];
  errSpy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void logged.push(a.join(" ")));
  expect(Bun.which("security", { PATH: process.env.PATH })).toBe(join(fakeDir, "bin", "security")); // never the real keychain
});
afterEach(() => {
  errSpy.mockRestore();
  fakes.restore();
  removeTempDir(fakeDir);
});

describe("login keychain by path", () => {
  test("the default keychain is System: add, find and delete name the login keychain explicitly", async () => {
    const login = loginKeychainPath();
    expect(login).toBe(join(ctx.home, "Library", "Keychains", "login.keychain-db"));
    await macStore.put("tok", VALUE);
    expect(readFileSync(join(fakes.store, "tok"), "utf8")).toBe(VALUE);
    expect(log()).toContain(`stdin add-generic-password -U -s claude-manager -a tok -X <hex> "${login}"`);
    expect(log()).toContain(`security find-generic-password -s claude-manager -a tok -w ${login}`);
    expect(await macStore.read("tok")).toBe(VALUE);
    await macStore.remove("tok");
    expect(log()).toContain(`security delete-generic-password -s claude-manager -a tok ${login}`);
    expect(existsSync(join(fakes.store, "tok"))).toBe(false);
    expect(log()).not.toContain(VALUE);
  });

  test("success: Settings says the login keychain, with no reason, and no file copy is left", async () => {
    await plainFile.put("tok", "older");
    await macStore.put("tok", VALUE);
    expect(existsSync(fileCopy("tok"))).toBe(false);
    expect(macStore.label).toBe("the login keychain");
    expect(await secretStoreStatus("darwin")).toEqual({ store: "keychain", label: "the login keychain", reason: null, fix: null });
  });
});

describe("fallback to the file store", () => {
  test("the login keychain is locked: the value goes to a mode-600 file and Settings says why", async () => {
    process.env.FAKE_LOCKED = "1";
    await macStore.put("tok", VALUE);
    expect(statSync(fileCopy("tok")).mode & 0o777).toBe(0o600);
    expect(existsSync(join(fakes.store, "tok"))).toBe(false);
    expect(await macStore.read("tok")).toBe(VALUE);
    expect(macStore.label).toBe(plainFile.label);
    const s = await secretStoreStatus("darwin");
    expect(s.store).toBe("file");
    expect(s.reason).toContain("the login keychain is locked");
    expect(s.fix).toBe(`security unlock-keychain "${loginKeychainPath()}"`);
  });

  test("a write refused with -61 (exit 195) falls back, and a secret saved earlier in the keychain is still read", async () => {
    await macStore.put("old", "old-value");
    process.env.FAKE_ADD_EXIT = "195";
    await macStore.put("new", VALUE);
    expect(readFileSync(fileCopy("new"), "utf8")).toBe(VALUE);
    expect(await macStore.read("old")).toBe("old-value");
    expect(await macStore.read("new")).toBe(VALUE);
    expect((await secretStoreStatus("darwin")).reason).toContain("refused to write to the login keychain");
    expect(logged.join("\n")).not.toContain(VALUE);
  });

  test("a later keychain save replaces the file copy, so the newer value wins and nothing is lost", async () => {
    process.env.FAKE_LOCKED = "1";
    await macStore.put("tok", "from-file");
    delete process.env.FAKE_LOCKED;
    await macStore.put("tok", VALUE);
    expect(existsSync(fileCopy("tok"))).toBe(false);
    expect(await macStore.read("tok")).toBe(VALUE);
  });
});

describe("human errors", () => {
  test("a failed save names what failed, the store and the fix; the raw output goes to the log only", async () => {
    process.env.FAKE_ADD_EXIT = "1";
    const err = await macStore.put("tok", VALUE).then(() => null, (e: Error) => e);
    expect(err?.message).toBe(`Could not save secret tok in the login keychain (security exit 1; details are in the log). Fix: unlock it with: security unlock-keychain "${loginKeychainPath()}", or run "claude-manager doctor"`);
    expect(err?.message).not.toContain("SecKeychainItemCreateFromContent");
    expect(logged.join("\n")).toContain("raw-tool-output");
    expect(logged.join("\n")).not.toContain(VALUE);
  });

  test("a locked keychain on read says so in plain words, with the unlock command", async () => {
    await keychain.put("tok", VALUE);
    process.env.FAKE_LOCKED = "1";
    await expect(macStore.read("tok")).rejects.toThrow(`Could not read secret tok in the login keychain: the login keychain is locked, and this process has no screen session to ask for the password (ssh or a background service). Fix: unlock it with: security unlock-keychain "${loginKeychainPath()}"`);
  });
});

describe("doctor probe", () => {
  test("pass: writes, reads back and deletes a throwaway name", async () => {
    const c = await checkSecretStore({ backend: macStore, status: () => secretStoreStatus("darwin") });
    expect(c).toEqual({ ok: true, label: "secret store: the login keychain (write, read and delete work)" });
    expect(log()).toContain(`-a ${PROBE_NAME}`);
    expect(existsSync(join(fakes.store, PROBE_NAME))).toBe(false);
  });

  test("locked: the file store works, so a warning with the reason and the fix", async () => {
    process.env.FAKE_LOCKED = "1";
    const c = await checkSecretStore({ backend: macStore, status: () => secretStoreStatus("darwin") });
    expect(c.ok).toBe("warn");
    expect(c.label).toContain("the login keychain is locked");
    expect(c.label).toContain(`Fix: unlock the login keychain with: security unlock-keychain "${loginKeychainPath()}"`);
    expect(existsSync(fileCopy(PROBE_NAME))).toBe(false);
  });

  test("fail: the probe error and a Fix line", async () => {
    process.env.FAKE_ADD_EXIT = "1";
    const c = await checkSecretStore({ backend: keychain, status: () => secretStoreStatus("darwin") });
    expect(c.ok).toBe(false);
    expect(c.label).toStartWith("secret store (the login keychain): write, read and delete probe failed: Could not save secret claude-manager-doctor-probe");
    expect(c.label).toContain("Fix: unlock it with: security unlock-keychain");
  });
});

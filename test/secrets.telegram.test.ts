import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maskText } from "../src/claude/secret.mask.ts";
import { CliError } from "../src/cli.error.ts";
import { runSecret, type SecretDeps } from "../src/commands/secret.command.ts";
import { keychain } from "../src/secrets/secrets.backend.ts";
import { readIndex } from "../src/secrets/secrets.index.ts";
import { HOST_ONLY_SECRETS } from "../src/secrets/secrets.names.ts";
import { removeSecret, storeSecret } from "../src/secrets/secrets.store.ts";
import { TELEGRAM_NODE_SECRET, TELEGRAM_TOKEN_SECRET } from "../src/telegram/telegram.types.ts";
import { installFakes } from "./secrets.fake.ts";
import { removeTempDir, useTempHome } from "./test.home.ts";

// H2: the bot token is host-only. `secret exec` refuses it for agents and the owner alike; the owner's `secret set` still works.

useTempHome();
const VALUE = "123456789:AAtestTOKENtestTOKENtestTOKENtest12"; // test-only
const OWNER = { agent: false, id: null, by: "cli" };
const AGENT = { agent: true, id: "s-1", by: "manager:s-1" };

let fakes: ReturnType<typeof installFakes>;
let fakeDir: string;
let shown: string[];
const deps = (extra: SecretDeps = {}): SecretDeps => ({
  caller: OWNER, backend: keychain, readValue: async () => VALUE,
  out: (t) => void shown.push(t), execOut: (b) => void shown.push(String(b)), execErr: (b) => void shown.push(String(b)), hasTty: () => true, ...extra,
});

beforeEach(() => {
  fakeDir = mkdtempSync(join(tmpdir(), "cm-fakes-"));
  fakes = installFakes(fakeDir);
  shown = [];
  expect(Bun.which("security", { PATH: process.env.PATH })).toBe(join(fakeDir, "bin", "security")); // never the real Keychain
});
afterEach(() => {
  fakes.restore();
  removeTempDir(fakeDir);
});

/** The CliError `runSecret(args)` rejects with. */
async function refusal(args: string[], d: SecretDeps): Promise<CliError> {
  const err = await runSecret(args, d).then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(CliError);
  return err as CliError;
}

describe("host-only secrets", () => {
  test("the bot token is in the host-only set", () => {
    expect(HOST_ONLY_SECRETS).toContain(TELEGRAM_TOKEN_SECRET);
  });

  test("the owner's secret set still stores the bot token", async () => {
    expect(await runSecret(["set", TELEGRAM_TOKEN_SECRET], deps())).toBe(0);
    expect(readFileSync(join(fakes.store, TELEGRAM_TOKEN_SECRET), "utf8") === VALUE).toBe(true);
    expect(Object.hasOwn(await readIndex(), TELEGRAM_TOKEN_SECRET)).toBe(true);
  });

  test("secret exec of the bot token is refused for an agent and for the owner, before the store is read", async () => {
    await runSecret(["set", TELEGRAM_TOKEN_SECRET], deps());
    const logBefore = readFileSync(fakes.log, "utf8");
    for (const caller of [AGENT, OWNER]) {
      const err = await refusal(["exec", TELEGRAM_TOKEN_SECRET, "--stdin", "--", "cat"], deps({ caller }));
      expect([err.reason, err.message.includes("host")]).toEqual(["conflict", true]);
    }
    expect(readFileSync(fakes.log, "utf8")).toBe(logBefore); // no Keychain read happened
    expect(shown.join("\n").includes(VALUE)).toBe(false);
  });

  test("a node's Telegram link is host-only too: secret exec refuses it for agent and owner", async () => {
    expect(HOST_ONLY_SECRETS).toContain(TELEGRAM_NODE_SECRET);
    await runSecret(["set", TELEGRAM_NODE_SECRET], deps());
    const logBefore = readFileSync(fakes.log, "utf8");
    for (const caller of [AGENT, OWNER]) {
      const err = await refusal(["exec", TELEGRAM_NODE_SECRET, "--stdin", "--", "cat"], deps({ caller }));
      expect([err.reason, err.message.includes("host")]).toEqual(["conflict", true]);
    }
    expect(readFileSync(fakes.log, "utf8")).toBe(logBefore);
    expect(shown.join("\n").includes(VALUE)).toBe(false);
  });

  test("other secrets still run through secret exec", async () => {
    await runSecret(["set", "plain-one"], deps());
    expect(await runSecret(["exec", "plain-one", "--env", "X", "--", "sh", "-c", "test -n \"$X\""], deps({ caller: AGENT }))).toBe(0);
  });
});

describe("the masker knows the token shape", () => {
  test("a bot token in prose or settings text is masked; a short id:word pair is not", () => {
    for (const prose of [false, true]) {
      const out = maskText(`my bot is ${VALUE} ok`, { prose });
      expect([out.masked, out.text.includes(VALUE)]).toEqual([true, false]);
      expect(maskText("see ticket 12345678:fixme", { prose }).masked).toBe(false);
    }
  });
});

describe("storeSecret and removeSecret", () => {
  test("store keeps the first created date and the old note; remove reports whether it existed", async () => {
    await storeSecret("note-kept", "v1", { note: "first", backend: keychain });
    const created = (await readIndex())["note-kept"]!.created;
    await storeSecret("note-kept", "v2", { backend: keychain });
    expect((await readIndex())["note-kept"]).toEqual({ created, note: "first" });
    expect(readFileSync(join(fakes.store, "note-kept"), "utf8")).toBe("v2");
    expect(await removeSecret("note-kept", keychain)).toBe(true);
    expect(await removeSecret("note-kept", keychain)).toBe(false);
    expect(Object.hasOwn(await readIndex(), "note-kept")).toBe(false);
  });

  test("a bad name is refused before anything is stored", async () => {
    await expect(storeSecret("Bad Name", "v", { backend: keychain })).rejects.toThrow("Invalid secret name");
  });
});

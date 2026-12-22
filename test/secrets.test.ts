import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runSecret, type SecretDeps } from "../src/commands/secret.command.ts";
import { desktopStore, headlessStore, KEYRING_LOOKUP_TIMEOUT_MS, keychain, libsecret, macStore, pickBackend, plainFile, secretStoreStatus } from "../src/secrets/secrets.backend.ts";
import { HOST_ONLY_SECRETS, SECRET_CODE_NAMES } from "../src/secrets/secrets.names.ts";
import { Redactor } from "../src/secrets/secrets.redact.ts";
import { installFakes } from "./secrets.fake.ts";
import { removeTempDir, useTempHome } from "./test.home.ts";

const ctx = useTempHome();

describe("secret code names", () => {
  test("the speech key readers are blocked and the speech keys are host-only", () => {
    for (const n of ["host.voice", "startVoiceFor", "telegram.listen", "hostTranscriber"]) expect(SECRET_CODE_NAMES).toContain(n);
    for (const n of ["tts-token", "speech-key-groq", "speech-key-openrouter"]) expect(HOST_ONLY_SECRETS).toContain(n);
  });

  test("the host-only list is exactly these names", () => {
    expect(HOST_ONLY_SECRETS).toEqual([
      "telegram-bot-token", "telegram-node-link", "cm-feedback-token", "cm-feedback-admin", "cm-feedback-devices", "cm-feedback-reader",
      "claude-manager-signing-keychain", "tts-token", "speech-key-openai", "speech-key-openrouter", "speech-key-groq",
    ]);
  });
});
const VALUE = "hunter2-Sup3r/secret";
const OWNER = { agent: false, id: null, by: "cli" };
const AGENT = { agent: true, id: "s-1", by: "manager:s-1" };

let fakes: ReturnType<typeof installFakes>;
let fakeDir: string;
let shown: string[];
const deps = (extra: SecretDeps = {}): SecretDeps => ({
  caller: OWNER, backend: keychain, readValue: async () => VALUE,
  out: (t) => void shown.push(t), execOut: (t) => void shown.push(String(t)), execErr: (t) => void shown.push(String(t)), hasTty: () => true, ...extra,
});
beforeEach(() => {
  fakeDir = mkdtempSync(join(tmpdir(), "cm-fakes-"));
  fakes = installFakes(fakeDir);
  shown = [];
  // never the real Keychain: the fake must be what a spawn finds first
  expect(Bun.which("security", { PATH: process.env.PATH })).toBe(join(fakeDir, "bin", "security"));
});
afterEach(() => {
  fakes.restore();
  removeTempDir(fakeDir);
});

/** Every file under `dir`, with its text. */
function allFiles(dir: string): [string, string][] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(join(dir, e.name)) : [[join(dir, e.name), readFileSync(join(dir, e.name), "utf8")] as [string, string]]));
}

describe("set and list", () => {
  test("the value is stored and never appears in argv, output, the index or any file under the app dir", async () => {
    expect(await runSecret(["set", "noc-sudo", "--note", "noc-1 sudo"], deps())).toBe(0);
    expect(await runSecret(["list"], deps())).toBe(0);
    expect(readFileSync(join(fakes.store, "noc-sudo"), "utf8")).toBe(VALUE); // the fake Keychain holds it
    expect(readFileSync(fakes.log, "utf8")).toContain("security -i"); // set went through stdin
    expect(readFileSync(fakes.log, "utf8")).not.toContain(VALUE);
    expect(shown.join("\n")).not.toContain(VALUE);
    expect(shown.join("\n")).toContain("noc-sudo");
    expect(shown.join("\n")).toContain("noc-1 sudo");
    for (const [path, text] of allFiles(ctx.app)) expect([path, text.includes(VALUE)]).toEqual([path, false]);
    expect(JSON.parse(readFileSync(join(ctx.app, "secrets.json"), "utf8"))["noc-sudo"].note).toBe("noc-1 sudo");
  });

  test("bad names and an empty value are refused before anything is stored", async () => {
    for (const bad of ["Upper", "-x", "a b", "", "x".repeat(65)]) await expect(runSecret(["set", bad], deps())).rejects.toThrow(/Invalid secret name/);
    await expect(runSecret(["set", "ok"], deps({ readValue: async () => { throw new CliError("empty"); } }))).rejects.toThrow("empty");
    expect(existsSync(join(ctx.app, "secrets.json"))).toBe(false);
  });

  test("a flag cannot carry the value", async () => {
    await expect(runSecret(["set", "a", "--value", VALUE], deps())).rejects.toThrow(/expected <name>/);
    expect(existsSync(join(fakes.store, "a"))).toBe(false);
  });

  test("a failing tool never leaks the value in the error", async () => {
    const failing = { ...keychain, put: async () => { throw new CliError("x"); } };
    await expect(runSecret(["set", "a"], deps({ backend: failing }))).rejects.toThrow("x");
  });
});

describe("owner only", () => {
  test("an agent cannot set or rm; it can list and exec", async () => {
    await runSecret(["set", "tok"], deps());
    for (const args of [["set", "tok2"], ["rm", "tok"]]) await expect(runSecret(args, deps({ caller: AGENT }))).rejects.toThrow(/Only the owner can do this/);
    expect(existsSync(join(fakes.store, "tok2"))).toBe(false);
    expect(existsSync(join(fakes.store, "tok"))).toBe(true);
    expect(await runSecret(["list"], deps({ caller: AGENT }))).toBe(0);
    expect(await runSecret(["exec", "tok", "--", "true"], deps({ caller: AGENT }))).toBe(0);
  });

  test("the owner removes a secret from the store and the index", async () => {
    await runSecret(["set", "tok"], deps());
    expect(await runSecret(["rm", "tok"], deps())).toBe(0);
    expect(existsSync(join(fakes.store, "tok"))).toBe(false);
    expect(JSON.parse(readFileSync(join(ctx.app, "secrets.json"), "utf8"))).toEqual({});
    await expect(runSecret(["rm", "tok"], deps())).rejects.toThrow(/No secret named tok/);
  });
});

describe("exec", () => {
  beforeEach(async () => {
    await runSecret(["set", "tok"], deps());
    shown.length = 0;
  });

  test("the value reaches the child in the env var, and is *** in its output; the exit code passes through", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const cmd = ["exec", "tok", "--env", "MY_TOKEN", "--", "sh", "-c", 'echo "got $MY_TOKEN"; echo "$MY_TOKEN" >&2; exit 7'];
    expect(await runSecret(cmd, deps({ execOut: (t) => void out.push(String(t)), execErr: (t) => void err.push(String(t)) }))).toBe(7);
    expect([out.join(""), err.join("")]).toEqual(["got ***\n", "***\n"]);
  });

  test("--stdin pipes the value to the child; the default env var is SECRET", async () => {
    expect(await runSecret(["exec", "tok", "--stdin", "--", "sh", "-c", "cat; echo; echo ${SECRET:-unset}"], deps())).toBe(0);
    expect(shown.join("")).toBe("***\nunset\n");
    shown.length = 0;
    await runSecret(["exec", "tok", "--", "sh", "-c", "echo $SECRET"], deps());
    expect(shown.join("")).toBe("***\n");
  });

  test("a value split across the child's writes is still redacted", async () => {
    const script = `printf %s "pre ${VALUE.slice(0, 9)}"; sleep 0.3; printf %s "${VALUE.slice(9)} post"; echo`;
    await runSecret(["exec", "tok", "--", "sh", "-c", script], deps());
    expect(shown.join("")).toBe("pre *** post\n");
    expect(shown.join("")).not.toContain("hunter2");
  });

  test("the value is never in the spawned argv of exec, only the child's own", async () => {
    await runSecret(["exec", "tok", "--", "true"], deps());
    expect(readFileSync(fakes.log, "utf8")).not.toContain(VALUE);
  });

  test("errors: unknown secret, missing command, bad flag", async () => {
    await expect(runSecret(["exec", "nope", "--", "true"], deps())).rejects.toThrow(/No secret named nope/);
    await expect(runSecret(["exec", "tok"], deps())).rejects.toThrow(/after --/);
    await expect(runSecret(["exec", "tok", "--value", "x", "--", "true"], deps())).rejects.toThrow(/expected \[--env VAR \| --stdin\]/);
  });
});

describe("Redactor", () => {
  test.each([1, 2, 3, 5, 7])("any split of the stream into %i-char chunks gives the same text", (size) => {
    const text = `a ${VALUE} b ${VALUE}${VALUE} c ${VALUE.slice(0, 5)} end`;
    const r = new Redactor(VALUE);
    let out = "";
    for (let i = 0; i < text.length; i += size) out += r.push(Buffer.from(text.slice(i, i + size))).toString();
    expect((out + r.flush().toString())).toBe(`a *** b ****** c ${VALUE.slice(0, 5)} end`);
  });
  test("a one-character value is masked", () => {
    const r = new Redactor("x");
    expect(r.push(Buffer.from("axb")).toString() + r.flush().toString()).toBe("a***b");
  });
});

describe("backends", () => {
  test("Windows says it is not supported yet, and nothing is stored", async () => {
    await expect(runSecret(["set", "a"], { caller: OWNER, platform: "win32", readValue: async () => VALUE })).rejects.toThrow(/not supported on Windows yet/);
    expect(() => pickBackend("win32")).toThrow(/not supported on Windows yet/);
  });

  test("Linux uses secret-tool when present, else the file store", () => {
    const desktop = { DISPLAY: ":0" }; // test-only
    expect(pickBackend("linux", () => true, desktop)).toBe(desktopStore);
    expect(pickBackend("linux", () => false, desktop)).toBe(plainFile);
    expect(pickBackend("darwin")).toBe(macStore);
  });

  test("headless Linux: the file store takes writes, the keyring is still read, and on macOS nothing changes", async () => {
    expect(pickBackend("linux", () => true, {})).toBe(headlessStore);
    expect(pickBackend("linux", () => true, { WAYLAND_DISPLAY: "wayland-0" })).toBe(desktopStore);
    expect(pickBackend("linux", () => false, {})).toBe(plainFile);
    expect(pickBackend("darwin", () => true, {})).toBe(macStore); // no DISPLAY on a Mac is not headless
    expect(await secretStoreStatus("linux", () => true, {})).toMatchObject({ store: "file", label: plainFile.label });
    expect(await secretStoreStatus("linux", () => true, { DISPLAY: ":0" })).toMatchObject({ store: "keyring" });

    await libsecret.put("old", "from-keyring"); // saved earlier from a desktop session
    expect(await headlessStore.read("old")).toBe("from-keyring");
    await headlessStore.put("new", "from-file");
    expect(readFileSync(join(ctx.app, "secrets", "new"), "utf8")).toBe("from-file");
    expect(statSync(join(ctx.app, "secrets", "new")).mode & 0o777).toBe(0o600);
    expect(existsSync(join(fakes.store, "new"))).toBe(false); // a headless write never reaches the keyring
    await headlessStore.put("old", "newer");
    expect(await headlessStore.read("old")).toBe("newer"); // the file copy wins
    await headlessStore.remove("old");
    expect(await headlessStore.read("old")).toBeNull(); // the keyring copy is cleared too
    expect(existsSync(join(fakes.store, "old"))).toBe(false);
  });

  test("desktop Linux: a file copy written by the daemon is read, replaced by a keyring write, and cleared by rm", async () => {
    await headlessStore.put("tok", "daemon-copy"); // what a service or ssh session (no DISPLAY) saved
    expect(await desktopStore.read("tok")).toBe("daemon-copy");
    await desktopStore.put("tok", "desktop-copy");
    expect(existsSync(join(ctx.app, "secrets", "tok"))).toBe(false); // the stale file copy is gone
    expect(readFileSync(join(fakes.store, "tok"), "utf8")).toBe("desktop-copy");
    expect(await headlessStore.read("tok")).toBe("desktop-copy"); // so the daemon sees the new value too
    await headlessStore.put("tok", "again");
    await desktopStore.remove("tok");
    expect(existsSync(join(ctx.app, "secrets", "tok"))).toBe(false); // a desktop rm leaves no file copy for the daemon
    expect(existsSync(join(fakes.store, "tok"))).toBe(false);
    expect(await headlessStore.read("tok")).toBeNull();
  });

  test("desktop rm while the keyring cannot be asked fails loudly and removes nothing; headless rm warns and removes the file", async () => {
    await headlessStore.put("tok", "v");
    process.env.FAKE_KEYRING_ERR = "1";
    const warned: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = ((t: string) => (warned.push(String(t)), true)) as typeof process.stderr.write;
    try {
      await expect(desktopStore.remove("tok")).rejects.toThrow(/keyring could not be checked \(keyring is locked\).*nothing was removed/);
      expect(readFileSync(join(ctx.app, "secrets", "tok"), "utf8")).toBe("v");
      expect(await headlessStore.read("tok")).toBe("v"); // a read error on the fallback is just "not there"
      expect(await headlessStore.read("absent")).toBeNull();
      await headlessStore.remove("tok");
    } finally {
      process.stderr.write = write;
      delete process.env.FAKE_KEYRING_ERR;
    }
    expect(existsSync(join(ctx.app, "secrets", "tok"))).toBe(false);
    expect(warned.join("")).toContain("removed the file copy only");
    await headlessStore.remove("tok"); // a plain miss (no value, no error) is quiet
    expect(warned).toHaveLength(1);
  });

  test("a hung keyring is given up on after the lookup timeout on headless: read finds nothing, rm warns and removes the file", async () => {
    await headlessStore.put("tok", "v");
    process.env.FAKE_KEYRING_SLOW = "1"; // the fake lookup sleeps past KEYRING_LOOKUP_TIMEOUT_MS
    const warned: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = ((t: string) => (warned.push(String(t)), true)) as typeof process.stderr.write;
    try {
      expect(await headlessStore.read("absent")).toBeNull();
      await headlessStore.remove("tok");
    } finally {
      process.stderr.write = write;
      delete process.env.FAKE_KEYRING_SLOW;
    }
    expect(existsSync(join(ctx.app, "secrets", "tok"))).toBe(false);
    expect(warned.join("")).toContain(`timed out after ${KEYRING_LOOKUP_TIMEOUT_MS} ms`);
  }, 30_000);

  test("secret-tool: the value goes on stdin, not argv", async () => {
    await runSecret(["set", "tok"], deps({ backend: libsecret }));
    expect(readFileSync(join(fakes.store, "tok"), "utf8")).toBe(VALUE);
    expect(readFileSync(fakes.log, "utf8")).toContain("secret-tool store");
    expect(readFileSync(fakes.log, "utf8")).not.toContain(VALUE);
    shown.length = 0;
    await runSecret(["exec", "tok", "--", "sh", "-c", "echo $SECRET"], deps({ backend: libsecret }));
    expect(shown.join("")).toBe("***\n");
  });

  test("file store: mode 600 in a 700 folder", async () => {
    await runSecret(["set", "tok"], deps({ backend: plainFile }));
    const dir = join(ctx.app, "secrets");
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "tok")).mode & 0o777).toBe(0o600);
    shown.length = 0;
    await runSecret(["exec", "tok", "--", "sh", "-c", "echo $SECRET"], deps({ backend: plainFile }));
    expect(shown.join("")).toBe("***\n");
    await runSecret(["rm", "tok"], deps({ backend: plainFile }));
    expect(existsSync(join(dir, "tok"))).toBe(false);
  });
});

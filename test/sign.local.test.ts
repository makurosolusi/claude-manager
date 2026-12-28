import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { CODE_SIGN_ID, codesignArgs, ensureIdentity, localSignDisabled, signDir, signBundle, signKeychainPath, signLocal, SIGN_KEYCHAIN_SECRET, type SignIo } from "../src/install/sign.local.ts";
import { liveBinPath, promoteBinary } from "../src/install/live.binary.ts";
import { shouldSign, signBuild } from "../scripts/sign.ts";
import { useTempHome } from "./test.home.ts";
import { scriptBin } from "./test.platform.ts";

const ctx = useTempHome();
const SHA1 = "52212BE9AB426D30718A81148A83CCAC97FDFC36"; // test-only

/**
 * A fake process runner: records every call; `fail` decides which ones exit 1. codesign -dv reports CODE_SIGN_ID.
 * `launchctl bootstrap` plays the agent: it writes `agentCode` to the result file (6th script argument); null never does.
 */
function fakeIo(fail: (cmd: string[]) => boolean = () => false, agentCode: string | null = "0", opts: { agentErr?: (password: string) => string; createAddsToList?: boolean; identifier?: string } = {}) {
  const calls: string[][] = [];
  const warnings: string[] = [];
  const secrets = new Map<string, string>();
  const plists: string[] = [];
  const list = { now: ["/k/login.keychain-db"] }; // the fake `security`'s user search list
  const io: SignIo = {
    async run(cmd, stdin = "") {
      calls.push(cmd);
      if (fail(cmd)) return { code: 1, out: "", err: "error: The specified item could not be found in the keychain." };
      if (cmd[0] === "/usr/bin/security" && stdin.includes("create-keychain")) {
        writeFileSync(signKeychainPath(), "kc");
        if (opts.createAddsToList) list.now = [...list.now, signKeychainPath()];
      }
      if (cmd[0] === "/usr/bin/security" && cmd[1] === "list-keychains") {
        if (cmd[4] === "-s") list.now = cmd.slice(5);
        return { code: 0, out: list.now.map((k) => `    "${k}"\n`).join(""), err: "" };
      }
      if (cmd.includes("-fingerprint")) return { code: 0, out: `SHA1 Fingerprint=${SHA1.match(/../g)!.join(":")}\n`, err: "" };
      if (cmd[1] === "-dv") return { code: 0, out: "", err: `Executable=${cmd[2]}\nIdentifier=${opts.identifier ?? CODE_SIGN_ID}\n` };
      if (cmd[0] === "/bin/launchctl" && cmd[1] === "bootstrap") {
        const plist = readFileSync(cmd[3]!, "utf8");
        plists.push(plist);
        const args = [...plist.split("<array>")[1]!.split("</array>")[0]!.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]!);
        if (opts.agentErr) writeFileSync(`${args[6]!}.err`, opts.agentErr(secrets.get(SIGN_KEYCHAIN_SECRET)!));
        if (agentCode !== null) writeFileSync(args[6]!, `${agentCode}\n`);
      }
      return { code: 0, out: "", err: "" };
    },
    agent: { domain: "gui/501", sleep: async () => {}, timeoutMs: 50 },
    readSecret: async (name) => secrets.get(name) ?? null,
    storeSecret: async (name, value) => void secrets.set(name, value),
    warn: (msg) => void warnings.push(msg),
  };
  return { io, calls, warnings, secrets, plists, list };
}

/** A file that starts like a 64-bit Mach-O, so signLocal treats it as a binary to sign. */
function machO(name: string): string {
  const path = join(ctx.home, name);
  writeFileSync(path, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.alloc(60)]));
  return path;
}

describe("sign arguments", () => {
  test("ad hoc with the stable identifier", () => {
    expect(codesignArgs("/b")).toEqual(["/usr/bin/codesign", "--force", "--sign", "-", "--identifier", "com.makuro.claude-manager", "/b"]);
  });

  test("the build signs only darwin binaries, only on macOS, and checks the result", async () => {
    expect(shouldSign(undefined, "darwin")).toBe(true);
    expect(shouldSign("bun-darwin-x64", "darwin")).toBe(true);
    expect(shouldSign("bun-linux-x64", "darwin")).toBe(false);
    expect(shouldSign(undefined, "linux")).toBe(false);
    const { io, calls } = fakeIo();
    await signBuild("/out", io.run as never);
    expect(calls).toEqual([codesignArgs("/out"), ["/usr/bin/codesign", "-dv", "/out"], ["/usr/bin/codesign", "--verify", "--strict", "/out"]]);
    await expect(signBuild("/out", fakeIo((c) => c[1] === "--force").io.run as never)).rejects.toThrow("codesign /out as com.makuro.claude-manager failed");
  });
});

describe("signLocal", () => {
  test("signs with the local identity through a one-shot Aqua agent in the gui domain, then boots it out and removes its files", async () => {
    const { io, calls, warnings, secrets, plists } = fakeIo();
    const file = machO("cm");
    expect(await signLocal(file, io, "darwin")).toBe("local");
    expect(warnings).toEqual([]);
    const boot = calls.find((c) => c[1] === "bootstrap")!;
    expect(boot.slice(0, 3)).toEqual(["/bin/launchctl", "bootstrap", "gui/501"]);
    const label = /<key>Label<\/key><string>([^<]+)</.exec(plists[0]!)![1]!;
    expect(label).toStartWith("dev.claude-manager.sign.");
    expect(plists[0]).toContain("<key>LimitLoadToSessionType</key><string>Aqua</string>");
    expect(plists[0]).toContain(`<string>${signKeychainPath()}</string><string>${SHA1}</string><string>${CODE_SIGN_ID}</string><string>${file}</string>`);
    expect(calls).toContainEqual(["/bin/launchctl", "bootout", `gui/501/${label}`]);
    // Exact programs: one planted earlier on PATH is never run.
    expect([...new Set(calls.map((c) => c[0]))].sort()).toEqual(["/bin/launchctl", "/usr/bin/codesign", "/usr/bin/openssl", "/usr/bin/security"]);
    const password = secrets.get(SIGN_KEYCHAIN_SECRET)!;
    expect(plists[0]).not.toContain(password);
    expect(calls.some((c) => c.some((a) => a.includes(password)))).toBe(false);
    expect(readdirSync(signDir()).filter((f) => f.startsWith("dev."))).toEqual([]); // the run folder, password file included, is gone
  });

  const fallbacks: [string, Parameters<typeof fakeIo>, string][] = [
    ["no gui login session (bootstrap fails)", [(c) => c[1] === "bootstrap"], "no gui login session"],
    ["codesign fails in the agent", [() => false, "1"], "codesign in the signing agent: exit 1"],
    ["the agent never finishes", [() => false, null], "did not finish within 50 ms"],
  ];
  for (const [name, args, why] of fallbacks) {
    test(`falls back to ad hoc with the stable identifier and one warning line: ${name}`, async () => {
      const { io, calls, warnings } = fakeIo(...args);
      const file = machO("cm");
      expect(await signLocal(file, io, "darwin")).toBe("adhoc");
      expect(calls).toContainEqual(codesignArgs(file));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(why);
      expect(warnings[0]).toContain("signed ad hoc as com.makuro.claude-manager");
    });
  }

  test("never throws: when ad hoc fails too it warns and leaves the file", async () => {
    const { io, warnings } = fakeIo((c) => c[0] === "/usr/bin/codesign");
    expect(await signLocal(machO("cm"), io, "darwin")).toBe("unsigned");
    expect(warnings).toHaveLength(1);
  });

  test("skips scripts and other platforms without running anything", async () => {
    const { io, calls } = fakeIo();
    const script = join(ctx.home, "s.sh");
    writeFileSync(script, "#!/bin/sh\necho 1.0.0\n");
    expect(await signLocal(script, io, "darwin")).toBe("skipped");
    expect(await signLocal(machO("cm"), io, "linux")).toBe("skipped");
    expect(calls).toEqual([]);
  });
});

describe("signBundle", () => {
  const ID = "com.example.app"; // test-only

  test("signs the app under its own identifier with the hardened runtime", async () => {
    const { io, calls, plists } = fakeIo(undefined, "0", { identifier: ID });
    await signBundle("/x/claude-manager.app", ID, io);
    expect(plists[0]).toContain(`<string>${ID}</string><string>/x/claude-manager.app</string>`);
    expect(plists[0]).toContain("<string>runtime</string>");
    expect(calls).toContainEqual(["/usr/bin/codesign", "--verify", "--strict", "/x/claude-manager.app"]);
  });

  test("throws on failure and never signs ad hoc", async () => {
    const { io, calls } = fakeIo(undefined, "1", { identifier: ID });
    await expect(signBundle("/x/app", ID, io)).rejects.toThrow(`could not sign /x/app as ${ID}`);
    expect(calls.some((c) => c[0] === "/usr/bin/codesign" && c.includes("--sign"))).toBe(false);
  });

  test("with the real runner under test it refuses instead of touching the keychain", async () => {
    await expect(signBundle("/x/app", ID)).rejects.toThrow("local signing is off");
  });
});

describe("ensureIdentity", () => {
  test("creates the certificate, keychain and password once, then reuses them", async () => {
    const { io, calls, secrets } = fakeIo();
    const first = await ensureIdentity(io);
    expect(first).toMatchObject({ sha1: SHA1, keychain: signKeychainPath() });
    const password = secrets.get(SIGN_KEYCHAIN_SECRET)!;
    expect(password).toMatch(/^[0-9a-f]{48}$/);
    expect(calls.some((c) => c.includes(password))).toBe(false); // the password travels on stdin only
    const made = calls.length;
    expect(await ensureIdentity(io)).toEqual(first);
    expect(calls.length).toBe(made);
    expect(secrets.get(SIGN_KEYCHAIN_SECRET)).toBe(password);
  });

  test("a lost password makes a new identity", async () => {
    const { io, calls, secrets } = fakeIo();
    await ensureIdentity(io);
    secrets.clear();
    await ensureIdentity(io);
    expect(calls.filter((c) => c[1] === "req")).toHaveLength(2);
  });
});

const DEAD_PID = 2_147_483_000; // test-only: no such process
const dead = (pid: number) => pid !== DEAD_PID;

describe("hardening", () => {
  test("a killed run's work folder (it can hold an unencrypted key) is removed; a live run's is kept", async () => {
    const { io } = fakeIo();
    mkdirSync(join(signDir(), `new-${DEAD_PID}`), { recursive: true });
    writeFileSync(join(signDir(), `new-${DEAD_PID}`, "key.pem"), "-----BEGIN PRIVATE KEY-----"); // test-only
    mkdirSync(join(signDir(), "new-1"), { recursive: true });
    await ensureIdentity({ ...io, alive: dead });
    expect(existsSync(join(signDir(), `new-${DEAD_PID}`))).toBe(false);
    expect(existsSync(join(signDir(), "new-1"))).toBe(true);
  });

  test("a killed run's agent is booted out and its run folder (with the password file) removed before signing", async () => {
    const { io, calls } = fakeIo();
    const stale = `dev.claude-manager.sign.${DEAD_PID}-abcd1234`;
    mkdirSync(join(signDir(), stale), { recursive: true });
    writeFileSync(join(signDir(), stale, "stdin"), "secret\n"); // test-only
    expect(await signLocal(machO("cm"), io, "darwin")).toBe("local");
    expect(calls).toContainEqual(["/bin/launchctl", "bootout", `gui/501/${stale}`]);
    expect(existsSync(join(signDir(), stale))).toBe(false);
  });

  test("an identity the keychain no longer has is dropped, so the next run makes a new one", async () => {
    const { io, calls } = fakeIo(() => false, "1", { agentErr: () => "error: The specified item could not be found in the keychain.\n" });
    expect(await signLocal(machO("cm"), io, "darwin")).toBe("adhoc");
    expect(existsSync(join(signDir(), "identity.json"))).toBe(false);
    expect(existsSync(signKeychainPath())).toBe(true); // the keychain itself was fine
    await ensureIdentity(io);
    expect(calls.filter((c) => c[1] === "req")).toHaveLength(2);
  });

  test("a keychain the password no longer opens is dropped too; the password never reaches the warning", async () => {
    const { io, warnings } = fakeIo(() => false, "70", { agentErr: (pw) => `security: unlock-keychain -p ${pw}: bad\nunlock-keychain: returned -25293\n` });
    expect(await signLocal(machO("cm"), io, "darwin")).toBe("adhoc");
    expect(existsSync(signKeychainPath())).toBe(false);
    expect(warnings[0]).toContain("returned -25293");
    expect(warnings[0]).toContain("***");
    expect(warnings[0]).not.toMatch(/[0-9a-f]{48}/);
  });

  test("a failing security -i step has the password scrubbed from its error", async () => {
    const { io, warnings, secrets } = fakeIo();
    io.run = ((orig) => async (cmd: string[], stdin?: string) =>
      cmd[1] === "-i" ? { code: 0, out: "", err: `${stdin}create-keychain: returned -25292\n` } : orig(cmd, stdin))(io.run);
    expect(await signLocal(machO("cm"), io, "darwin")).toBe("adhoc");
    expect(warnings[0]).toContain("create the signing keychain");
    expect(warnings[0]).not.toContain(secrets.get(SIGN_KEYCHAIN_SECRET)!);
  });

  test("create-keychain adding itself to the search list is undone; an unchanged list is left alone", async () => {
    const added = fakeIo(() => false, "0", { createAddsToList: true });
    await ensureIdentity(added.io);
    expect(added.list.now).toEqual(["/k/login.keychain-db"]);
    expect(added.calls).toContainEqual(["/usr/bin/security", "list-keychains", "-d", "user", "-s", "/k/login.keychain-db"]);
    const same = fakeIo();
    await ensureIdentity(same.io);
    expect(same.calls.some((c) => c[1] === "list-keychains" && c.includes("-s"))).toBe(false);
  });

  test("a lock left by a dead process is broken; one held by a live process ends in ad hoc at the deadline", async () => {
    mkdirSync(signDir(), { recursive: true });
    const lock = join(signDir(), "sign.lock");
    writeFileSync(lock, JSON.stringify({ pid: DEAD_PID, hostname: hostname(), startedAt: new Date().toISOString() }));
    expect(await signLocal(machO("cm"), fakeIo().io, "darwin")).toBe("local");
    writeFileSync(lock, JSON.stringify({ pid: process.pid, hostname: hostname(), startedAt: new Date().toISOString() }));
    const { io, warnings } = fakeIo();
    expect(await signLocal(machO("cm"), { ...io, deadlineMs: 100 }, "darwin")).toBe("adhoc");
    expect(warnings[0]).toContain("signed ad hoc");
  });

  test("past the overall deadline the binary is signed ad hoc", async () => {
    const { io, warnings } = fakeIo();
    expect(await signLocal(machO("cm"), { ...io, deadlineMs: 0 }, "darwin")).toBe("adhoc");
    expect(warnings[0]).toContain("signing deadline");
  });
});

test("the install copy keeps the source's bytes (nothing to sign in a script stand-in)", async () => {
  mkdirSync(join(ctx.home, "build"), { recursive: true });
  const src = await scriptBin(join(ctx.home, "build", "claude-manager"), 'console.log("1.2.3");\n');
  const info = await promoteBinary(src);
  expect(readFileSync(liveBinPath()).equals(readFileSync(src))).toBe(true);
  expect(info.sha256).toBe(new Bun.CryptoHasher("sha256").update(readFileSync(src)).digest("hex"));
});

describe("no real signing under test or a foreign HOME", () => {
  test("the preload turns real signing off for every test process", () => {
    expect(process.env.CM_LOCAL_SIGN).toBe("off");
  });

  test("localSignDisabled: env off, or a HOME that is not the user's", () => {
    expect(localSignDisabled({ HOME: "/h", CM_LOCAL_SIGN: "off" }, "/h")).toBe(true);
    expect(localSignDisabled({ HOME: "/tmp/x" }, "/h")).toBe(true);
    expect(localSignDisabled({ HOME: "/h" }, "/h")).toBe(false);
  });

  test("signLocal with the real runner and CM_LOCAL_SIGN=off or a temp HOME skips: no security, no launchctl", async () => {
    const file = machO("skip-bin");
    const spawned: unknown[] = [];
    const spy = spyOn(Bun, "spawn").mockImplementation(((...a: unknown[]) => void spawned.push(a)) as never);
    try {
      expect(await signLocal(file, undefined, "darwin")).toBe("skipped"); // env off, and HOME is a temp dir
      const saved = process.env.CM_LOCAL_SIGN;
      delete process.env.CM_LOCAL_SIGN;
      try {
        expect(await signLocal(file, undefined, "darwin")).toBe("skipped"); // temp HOME alone
      } finally {
        process.env.CM_LOCAL_SIGN = saved;
      }
    } finally {
      spy.mockRestore();
    }
    expect(spawned).toEqual([]);
  });
});

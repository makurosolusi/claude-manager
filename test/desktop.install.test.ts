import { describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { embedsHelper, writeDesktopHelper } from "../scripts/build.ts";
import { runUninstall } from "../src/commands/uninstall.command.ts";
import { configPath, loadConfig, saveConfig } from "../src/config/config.store.ts";
import * as desktop from "../src/desktop/desktop.install.ts";
import { type DesktopDeps, desktopAppPath, desktopPlistPath, desktopSocketPath, disableDesktop, enableDesktop, installedHelperVersion, oldRowOn, removeDesktop, resetGrant } from "../src/desktop/desktop.install.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { codesignArgs, signBundle, signKeychainPath, type SignIo } from "../src/install/sign.local.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const ID = "com.makuro.claude-manager.desktop";

/** A fake helper folder, a home with a space and an accent, and fake outside steps that record every call. */
function fake(over: Partial<DesktopDeps> = {}, version = "aaaaaaaaaaaa") {
  const bundle = join(ctx.home, `bin-${version}`);
  mkdirSync(bundle, { recursive: true });
  writeFileSync(join(bundle, "helper"), "binary");
  writeFileSync(join(bundle, "Info.plist"), "<dict><key>CFBundleExecutable</key><string>cm-helper</string></dict>");
  writeFileSync(join(bundle, "AppIcon.icns"), "icon");
  writeFileSync(join(bundle, "version"), `${version}\n`);
  const calls: string[] = [];
  const failing: Record<string, string> = {};
  const deps: DesktopDeps = {
    platform: "darwin",
    osRelease: "24.6.0",
    home: join(ctx.home, "José Home"),
    uid: 501,
    supervised: true,
    bundle,
    run: async (cmd) => {
      const name = `${cmd[0]} ${cmd[1]}`;
      calls.push(name);
      return failing[name] ? { code: 1, out: "", err: failing[name] } : { code: 0, out: "", err: "" };
    },
    sign: async (_app, id) => void calls.push(`sign ${id}`),
    write: (path, data, mode) => {
      calls.push(`write ${path.split("/").at(-1)}`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data, { mode });
    },
    sleep: async () => {},
    ...over,
  };
  return { deps, calls, failing };
}

const enabled = async () => (await loadConfig()).desktop?.enabled === true;
const gone = (d: DesktopDeps) => !existsSync(desktopAppPath(d.home)) && !existsSync(desktopPlistPath(d.home));

describe("enableDesktop", () => {
  test("clean Mac: reset, write, sign, bootstrap, then on", async () => {
    const { deps, calls } = fake();
    expect(await enableDesktop(deps)).toEqual({ ok: true });
    expect(calls).toEqual([
      "tccutil reset", "tccutil reset", "launchctl bootout",
      "write cm-helper", "write Info.plist", "write AppIcon.icns", "write version",
      `sign ${ID}`, "write dev.claude-manager.desktop.plist", "launchctl bootstrap",
    ]);
    expect(await enabled()).toBe(true);
    const plist = readFileSync(desktopPlistPath(deps.home), "utf8");
    expect(plist).toContain(`<string>${join(desktopAppPath(deps.home), "Contents", "MacOS", "cm-helper")}</string>`);
    expect(plist).toContain(`<key>SockPathName</key><string>${desktopSocketPath()}</string>`);
    expect(plist).toContain("<key>SockPathMode</key><integer>384</integer>");
    expect(plist).toContain("<key>ThrottleInterval</key><integer>1</integer>");
    expect(plist).not.toMatch(/RunAtLoad|KeepAlive/);
    expect(installedHelperVersion(deps.home)).toBe("aaaaaaaaaaaa");
  });

  test("an open socket folder made before is closed to others", async () => {
    const dir = dirname(desktopSocketPath());
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o755);
    expect(await enableDesktop(fake().deps)).toEqual({ ok: true });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  test("the same version again changes nothing;a job that is not loaded is loaded", async () => {
    const { deps, calls, failing } = fake();
    await enableDesktop(deps);
    calls.length = 0;
    expect(await enableDesktop(deps)).toEqual({ ok: true });
    expect(calls).toEqual(["launchctl print"]);
    calls.length = 0;
    failing["launchctl print"] = "not found";
    expect(await enableDesktop(deps)).toEqual({ ok: true });
    expect(calls).toEqual(["launchctl print", "launchctl bootstrap"]);
  });

  test("another helper version replaces the app and keeps the permissions", async () => {
    await enableDesktop(fake().deps);
    const next = fake({}, "bbbbbbbbbbbb");
    expect(await enableDesktop(next.deps)).toEqual({ ok: true });
    expect(next.calls).not.toContain("tccutil reset");
    expect(next.calls[0]).toBe("launchctl bootout");
    expect(next.calls).toContain(`sign ${ID}`);
    expect(installedHelperVersion(next.deps.home)).toBe("bbbbbbbbbbbb");
  });

  test("two clicks at once install once", async () => {
    const { deps, calls } = fake();
    expect(await Promise.all([enableDesktop(deps), enableDesktop(deps)])).toEqual([{ ok: true }, { ok: true }]);
    expect(calls.filter((c) => c.startsWith("sign"))).toHaveLength(1);
  });

  const failures: [string, (f: ReturnType<typeof fake>) => void, string][] = [
    ["signing", (f) => void (f.deps.sign = async () => { throw new Error("no gui session"); }), "sign"],
    ["reset", (f) => void (f.failing["tccutil reset"] = "boom"), "reset"],
    ["bootstrap", (f) => void (f.failing["launchctl bootstrap"] = "Input/output error"), "start"],
  ];
  for (const [name, breakIt, why] of failures) {
    test(`a failing ${name} step leaves nothing behind`, async () => {
      const f = fake();
      breakIt(f);
      expect(await enableDesktop(f.deps)).toMatchObject({ ok: false, why });
      expect(gone(f.deps)).toBe(true);
      expect(await enabled()).toBe(false);
    });
  }

  test("a failed update turns the feature off and removes it", async () => {
    await enableDesktop(fake().deps);
    const next = fake({ sign: async () => { throw new Error("locked keychain"); } }, "bbbbbbbbbbbb");
    expect(await enableDesktop(next.deps)).toMatchObject({ ok: false, why: "sign", detail: "locked keychain" });
    expect(gone(next.deps)).toBe(true);
    expect(await enabled()).toBe(false);
  });

  test("a bundle id macOS does not know yet is nothing to reset", async () => {
    const f = fake();
    f.failing["tccutil reset"] = `tccutil: No such bundle identifier "${ID}": OSStatus error -10814.`;
    expect(await enableDesktop(f.deps)).toEqual({ ok: true });
  });

  test("a broken helper folder is refused before anything is touched", async () => {
    const { deps, calls } = fake({ bundle: join(ctx.home, "nowhere") });
    expect(await enableDesktop(deps)).toMatchObject({ ok: false, why: "sign" });
    expect(calls).toEqual([]);
  });

  test("unsupported systems and a dashboard outside the service write nothing", async () => {
    for (const over of [{ platform: "linux" }, { platform: "win32" }, { osRelease: "22.6.0" }]) {
      const { deps, calls } = fake(over);
      expect(await enableDesktop(deps)).toMatchObject({ ok: false, why: "unsupported" });
      expect(calls).toEqual([]);
    }
    const { deps, calls } = fake({ supervised: false });
    expect(await enableDesktop(deps)).toMatchObject({ ok: false, why: "no-service" });
    expect(calls).toEqual([]);
    expect(existsSync(configPath())).toBe(false);
  });
});

describe("disable and remove", () => {
  test("disable removes the app, the plist and both permissions", async () => {
    const { deps, calls } = fake();
    await enableDesktop(deps);
    calls.length = 0;
    expect(await disableDesktop(deps)).toEqual({ ok: true });
    expect(calls).toEqual(["launchctl bootout", "tccutil reset", "tccutil reset"]);
    expect(gone(deps)).toBe(true);
    expect(existsSync(dirname(desktopAppPath(deps.home)))).toBe(false);
    expect(await enabled()).toBe(false);
  });

  test("disable when never enabled is ok", async () => {
    expect(await disableDesktop(fake().deps)).toEqual({ ok: true });
  });

  test("a failing tccutil still removes everything else", async () => {
    const { deps, failing } = fake();
    await enableDesktop(deps);
    failing["tccutil reset"] = "boom";
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await disableDesktop(deps)).toEqual({ ok: false, why: "reset-failed" });
      expect(await resetGrant("screen", deps)).toBe(false);
    } finally {
      error.mockRestore();
    }
    expect(gone(deps)).toBe(true);
    expect(await enabled()).toBe(false);
  });

  test("removeDesktop does nothing where Desktop never was, and says what is left when it cannot", async () => {
    const clean = fake();
    expect(await removeDesktop(clean.deps)).toEqual([]);
    expect(clean.calls).toEqual([]);
    await enableDesktop(clean.deps);
    clean.failing["launchctl bootout"] = "busy";
    const left = await removeDesktop(clean.deps);
    expect(left).toHaveLength(1);
    expect(left[0]).toContain("may still be loaded");
    expect(gone(clean.deps)).toBe(true);
  });

  test("uninstall removes Desktop first and goes on when something is left", async () => {
    const order: string[] = [];
    const remove = spyOn(desktop, "removeDesktop").mockImplementation(async () => (order.push("remove"), ["the app stays"]));
    const log = spyOn(console, "log").mockImplementation((line) => void order.push(String(line)));
    try {
      await install(resolveTarget("user"), await loadConfig());
      expect(await runUninstall([], { env: {} })).toBe(0);
      expect(order[0]).toBe("remove");
      expect(order[1]).toBe("Desktop was not removed completely:\n  the app stays");
      expect(order.join("\n")).toContain("Uninstalled (user scope)");
      order.length = 0;
      await install(resolveTarget("user"), await loadConfig());
      expect(await runUninstall(["--dry-run"], { env: {} })).toBe(0);
      expect(order).not.toContain("remove");
    } finally {
      remove.mockRestore();
      log.mockRestore();
    }
  });
});

test("only a true boolean in config.json turns Desktop on", async () => {
  mkdirSync(dirname(configPath()), { recursive: true });
  for (const value of [{ enabled: "yes" }, "on", null, {}, { enabled: false }]) {
    writeFileSync(configPath(), JSON.stringify({ desktop: value }));
    expect((await loadConfig()).desktop).toBeUndefined();
  }
  writeFileSync(configPath(), JSON.stringify({ desktop: { enabled: true } }));
  await saveConfig(await loadConfig());
  expect(JSON.parse(readFileSync(configPath(), "utf8")).desktop).toEqual({ enabled: true });
});

test("oldRowOn is the dashboard's own Accessibility answer, or null", () => {
  expect(oldRowOn("darwin", () => true)).toBe(true);
  expect(oldRowOn("linux", () => true)).toBeNull();
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(oldRowOn("darwin", () => { throw new Error("no ffi"); })).toBeNull();
  } finally {
    error.mockRestore();
  }
});

/** A signing runner that records calls; `agentCode` is what the one-shot agent reports for codesign. */
function signIo(agentCode = "0") {
  const calls: string[][] = [];
  const agentArgs: string[][] = [];
  const secrets = new Map<string, string>();
  const io: SignIo = {
    async run(cmd, stdin = "") {
      calls.push(cmd);
      if (cmd[0] === "security" && stdin.includes("create-keychain")) writeFileSync(signKeychainPath(), "kc");
      if (cmd.includes("-fingerprint")) return { code: 0, out: `SHA1 Fingerprint=${"AB:".repeat(19)}AB\n`, err: "" };
      if (cmd[1] === "-dv") return { code: 0, out: "", err: `Identifier=${ID}\n` };
      if (cmd[1] === "bootstrap") {
        const args = [...readFileSync(cmd[3]!, "utf8").split("<array>")[1]!.split("</array>")[0]!.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]!);
        agentArgs.push(args);
        writeFileSync(args[6]!, `${agentCode}\n`);
      }
      return { code: 0, out: "", err: "" };
    },
    agent: { domain: "gui/501", sleep: async () => {}, timeoutMs: 50 },
    readSecret: async (name) => secrets.get(name) ?? null,
    storeSecret: async (name, value) => void secrets.set(name, value),
    warn: () => {},
  };
  return { io, calls, agentArgs };
}

describe("signBundle", () => {
  test("signs the app under its own identifier with the hardened runtime", async () => {
    const { io, calls, agentArgs } = signIo();
    await signBundle("/x/claude-manager.app", ID, io);
    expect(agentArgs[0]!.slice(4)).toEqual([ID, "/x/claude-manager.app", agentArgs[0]![6]!, "runtime"]);
    expect(calls).toContainEqual(["codesign", "--verify", "--strict", "/x/claude-manager.app"]);
  });

  test("throws on failure and never signs ad hoc", async () => {
    const { io, calls } = signIo("1");
    await expect(signBundle("/x/app", ID, io)).rejects.toThrow(`could not sign /x/app as ${ID}`);
    expect(calls).not.toContainEqual(codesignArgs("/x/app"));
    expect(calls.some((c) => c[0] === "codesign" && c.includes("-"))).toBe(false);
  });

  test("with the real runner under test it refuses instead of touching the keychain", async () => {
    await expect(signBundle("/x/app", ID)).rejects.toThrow("local signing is off");
  });
});

describe("build", () => {
  test("only macOS binaries embed the helper, and a missing one stops the build", async () => {
    expect(embedsHelper("bun-darwin-x64", "linux")).toBe(true);
    expect(embedsHelper("bun-linux-x64", "darwin")).toBe(false);
    expect(embedsHelper(undefined, "linux")).toBe(false);
    const src = join(ctx.home, "bin-empty");
    await expect(writeDesktopHelper(join(ctx.home, "out"), src)).rejects.toThrow("bun run build:desktop");
    const { deps } = fake();
    await writeDesktopHelper(join(ctx.home, "out"), deps.bundle);
    expect(readFileSync(join(ctx.home, "out", "helper"), "utf8")).toBe("binary");
  });
});

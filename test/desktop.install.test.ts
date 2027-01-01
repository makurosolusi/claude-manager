import { describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { embedsHelper, writeDesktopHelper } from "../scripts/build.ts";
import { runUninstall } from "../src/commands/uninstall.command.ts";
import { configPath, loadConfig, saveConfig } from "../src/config/config.store.ts";
import * as desktop from "../src/desktop/desktop.install.ts";
import { type DesktopDeps, desktopAppPath, desktopPlistPath, desktopSocketPath, disableDesktop, enableDesktop, installedHelperVersion, oldRowOn, removeDesktop, resetGrant, resetLeft } from "../src/desktop/desktop.install.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { useTempHome } from "./test.home.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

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
  const programs = new Set<string>(); // every argv[0] given to the runner
  const failing: Record<string, string> = {};
  const deps: DesktopDeps = {
    platform: "darwin",
    osRelease: "24.6.0",
    home: join(ctx.home, "José Home"),
    uid: 501,
    supervised: true,
    bundle,
    run: async (cmd) => {
      const name = `${cmd[0]!.split("/").at(-1)} ${cmd[1]}`;
      programs.add(cmd[0]!);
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
  return { deps, calls, failing, programs };
}

const UNKNOWN = `tccutil: No such bundle identifier "${ID}": OSStatus error -10814.`;
const seen = () => join(dirname(desktopSocketPath()), "seen");
async function quiet<T>(fn: () => Promise<T>): Promise<T> {
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    return await fn();
  } finally {
    error.mockRestore();
  }
}

const enabled = async () => (await loadConfig()).desktop?.enabled === true;
const gone = (d: DesktopDeps) => !existsSync(desktopAppPath(d.home)) && !existsSync(desktopPlistPath(d.home));

describe("enableDesktop", () => {
  test("clean Mac: reset, write, sign, bootstrap, then on", async () => {
    const { deps, calls } = fake();
    expect(await enableDesktop(deps)).toEqual({ ok: true });
    expect(calls).toEqual([
      "tccutil reset", "tccutil reset",
      "write cm-helper", "write Info.plist", "write AppIcon.icns", "write version",
      `sign ${ID}`, "launchctl bootout", "write dev.claude-manager.desktop.plist", "launchctl bootstrap",
    ]);
    expect(await enabled()).toBe(true);
    const plist = readFileSync(desktopPlistPath(deps.home), "utf8");
    expect(plist).toContain(`<string>${join(desktopAppPath(deps.home), "Contents", "MacOS", "cm-helper")}</string>`);
    expect(plist).toContain(`<key>SockPathName</key><string>${desktopSocketPath()}</string>`);
    expect(plist).toContain("<key>SockPathMode</key><integer>384</integer>");
    expect(plist).toContain("<key>ThrottleInterval</key><integer>1</integer>");
    expect(plist).not.toMatch(/RunAtLoad|KeepAlive/);
    expect(plist.split("<key>ProcessType</key><string>Interactive</string>")).toHaveLength(2); // once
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
    const first = fake();
    await enableDesktop(first.deps);
    const path = desktopPlistPath(first.deps.home);
    writeFileSync(path, readFileSync(path, "utf8").replace(/.*ProcessType.*\n/, "")); // as an older version wrote it
    const next = fake({}, "bbbbbbbbbbbb");
    expect(await enableDesktop(next.deps)).toEqual({ ok: true });
    expect(readFileSync(desktopPlistPath(next.deps.home), "utf8")).toContain("<key>ProcessType</key>");
    expect(next.calls).not.toContain("tccutil reset");
    expect(next.calls.indexOf(`sign ${ID}`)).toBeLessThan(next.calls.indexOf("launchctl bootout"));
    expect(installedHelperVersion(next.deps.home)).toBe("bbbbbbbbbbbb");
    expect(existsSync(join(dirname(desktopAppPath(next.deps.home)), ".old"))).toBe(false);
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

  const updates: [string, DesktopDeps["sign"], string, string[]][] = [
    ["a failed signature", async () => { throw new Error("locked keychain"); }, "sign", []],
    // The new app vanishes after signing, so the old one is already moved aside when the swap fails.
    ["a swap that fails half way", async (app) => rmSync(app, { recursive: true }), "start", ["launchctl bootout", "launchctl print", "launchctl bootstrap"]],
  ];
  for (const [name, sign, why, launchd] of updates) {
    test(`${name} in an update keeps the old app, its service and its permissions`, async () => {
      await enableDesktop(fake().deps);
      const next = fake({ sign }, "bbbbbbbbbbbb");
      next.failing["launchctl print"] = "not loaded";
      const plist = readFileSync(desktopPlistPath(next.deps.home), "utf8");
      expect(await quiet(() => enableDesktop(next.deps))).toMatchObject({ ok: false, why });
      expect(next.calls.filter((c) => !c.startsWith("write"))).toEqual(launchd);
      expect(installedHelperVersion(next.deps.home)).toBe("aaaaaaaaaaaa");
      expect(readFileSync(desktopPlistPath(next.deps.home), "utf8")).toBe(plist);
      expect(await enabled()).toBe(true);
      expect(existsSync(join(dirname(desktopAppPath(next.deps.home)), ".new"))).toBe(false);
    });
  }

  test("a bundle id macOS does not know yet is nothing to reset, also where Desktop never was", async () => {
    const f = fake();
    f.failing["tccutil reset"] = UNKNOWN;
    expect(await disableDesktop(f.deps)).toEqual({ ok: true });
    expect(await enableDesktop(f.deps)).toEqual({ ok: true });
  });

  test("programs are run by their full path, never looked up on PATH", async () => {
    const f = fake();
    await enableDesktop(f.deps);
    await enableDesktop(f.deps);
    await disableDesktop(f.deps);
    expect([...f.programs].sort()).toEqual(["/bin/launchctl", "/usr/bin/tccutil"]);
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

  // [case, does macOS know the id once the app is back, helper files readable, result, tccutil calls]
  const appGone: [string, boolean, boolean, object, number][] = [
    ["put back and reset", true, true, { ok: true }, 4],
    ["still unknown after it is put back", false, true, { ok: false, why: "reset-failed" }, 4],
    ["cannot be put back", true, false, { ok: false, why: "reset-failed" }, 2],
  ];
  for (const [name, knows, readable, result, tries] of appGone) {
    test(`app deleted by hand, ${name}`, async () => {
      const { deps, calls } = fake();
      await enableDesktop(deps);
      rmSync(desktopAppPath(deps.home), { recursive: true });
      let asked = 0;
      const run: DesktopDeps["run"] = async (cmd) => {
        if (cmd[0] !== "/usr/bin/tccutil") return deps.run(cmd);
        asked++;
        return knows && existsSync(desktopAppPath(deps.home)) ? { code: 0, out: "", err: "" } : { code: 1, out: "", err: UNKNOWN };
      };
      const bundle = readable ? deps.bundle : join(ctx.home, "nowhere");
      calls.length = 0;
      expect(await quiet(() => resetGrant("ax", { ...deps, run, bundle }))).toBe(result === appGone[0]![3]);
      expect(existsSync(desktopAppPath(deps.home))).toBe(false); // a reset alone leaves no unsigned app behind
      asked = 0;
      expect(await quiet(() => disableDesktop({ ...deps, run, bundle }))).toEqual(result as never);
      expect(asked).toBe(tries);
      expect(gone(deps)).toBe(true);
    });
  }

  const marker = () => join(dirname(desktopSocketPath()), "reset-left");
  /** A tccutil that refuses the services in `refuse`, and knows our bundle id only while the app is there. */
  function mac(refuse: string[]) {
    const f = fake();
    const asked: string[] = [];
    const run: DesktopDeps["run"] = async (cmd) => {
      if (cmd[0] !== "/usr/bin/tccutil") return f.deps.run(cmd);
      const there = existsSync(desktopAppPath(f.deps.home));
      asked.push(`${cmd[2]} ${there ? "app" : "no app"}`);
      if (!there) return { code: 1, out: "", err: UNKNOWN };
      return refuse.includes(cmd[2]!) ? { code: 1, out: "", err: "boom" } : { code: 0, out: "", err: "" };
    };
    return { deps: { ...f.deps, run }, refuse, asked };
  }

  test("a failed reset is remembered: the next try puts the app back instead of taking it for never installed", async () => {
    const { deps, refuse, asked } = mac([]);
    await enableDesktop(deps);
    refuse.push("Accessibility", "ScreenCapture");
    for (let i = 0; i < 2; i++) {
      expect(await quiet(() => disableDesktop(deps))).toEqual({ ok: false, why: "reset-failed" });
      expect(gone(deps)).toBe(true);
      expect(JSON.parse(readFileSync(marker(), "utf8"))).toEqual(["ax", "screen"]);
    }
    refuse.length = asked.length = 0;
    expect(await disableDesktop(deps)).toEqual({ ok: true });
    expect(asked).toEqual(["Accessibility no app", "Accessibility app", "ScreenCapture no app", "ScreenCapture app"]);
    expect([existsSync(marker()), gone(deps)]).toEqual([false, true]);
  });

  test("only one reset fails: the marker names it, and the next success clears it", async () => {
    const { deps, refuse } = mac([]);
    await enableDesktop(deps);
    refuse.push("ScreenCapture");
    expect(await quiet(() => disableDesktop(deps))).toEqual({ ok: false, why: "reset-failed" });
    expect(resetLeft()).toEqual(["screen"]);
    refuse.length = 0;
    expect(await removeDesktop(deps)).toEqual([]);
    expect(resetLeft()).toEqual([]);
  });

  test("turned on again after a failed reset: the marker goes", async () => {
    const { deps, refuse } = mac([]);
    await enableDesktop(deps);
    refuse.push("Accessibility");
    await quiet(() => disableDesktop(deps));
    expect(await quiet(() => enableDesktop(deps))).toMatchObject({ ok: false, why: "reset" });
    expect(resetLeft()).toEqual(["ax"]);
    refuse.length = 0;
    expect(await enableDesktop(deps)).toEqual({ ok: true });
    expect(existsSync(marker())).toBe(false);
  });

  test("a marker nobody can read counts as both", () => {
    expect(resetLeft()).toEqual([]);
    mkdirSync(dirname(marker()), { recursive: true });
    for (const bad of ["", "{", "[]", '["all"]', "null"]) {
      writeFileSync(marker(), bad);
      expect(resetLeft()).toEqual(["ax", "screen"]);
    }
  });

  test("a marker that cannot be written is named in what is left, and turning off still ends", async () => {
    const { deps, refuse } = mac([]);
    await enableDesktop(deps);
    refuse.push("Accessibility");
    mkdirSync(join(marker(), "in the way"), { recursive: true });
    const left = await quiet(() => removeDesktop(deps));
    expect(left).toHaveLength(2);
    expect(left[1]).toContain("the permissions macOS kept (ax) could not be noted");
    expect(await quiet(() => disableDesktop(deps))).toEqual({ ok: false, why: "reset-failed" });
    expect(await enabled()).toBe(false);
  });

  test("turning off and uninstalling delete the pictures,also after a failed step, and keep the Stop", async () => {
    const f = fake();
    const stopped = join(dirname(desktopSocketPath()), "stopped");
    const leave = () => (mkdirSync(seen(), { recursive: true }), writeFileSync(join(seen(), "a.jpg"), "x"), writeFileSync(stopped, ""));
    await enableDesktop(f.deps);
    f.failing["tccutil reset"] = "boom";
    f.failing["launchctl bootout"] = "busy";
    for (const remove of [disableDesktop, removeDesktop, removeDesktop]) {
      leave(); // after the first round Desktop is no longer installed
      await quiet<unknown>(() => remove(f.deps));
      expect(existsSync(seen())).toBe(false);
      expect(existsSync(stopped)).toBe(true);
    }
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
      expect(order[1]).toBe(`${DESKTOP_NAME} was not removed completely:\n  the app stays`);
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

test("turning it off and on again keeps what he wants to be asked", async () => {
  const { deps } = fake();
  await enableDesktop(deps);
  await saveConfig({ ...(await loadConfig()), desktop: { enabled: true, ask: "unknown" } });
  await disableDesktop(deps);
  expect((await loadConfig()).desktop).toEqual({ enabled: false, ask: "unknown" });
  await enableDesktop(deps);
  expect((await loadConfig()).desktop).toEqual({ enabled: true, ask: "unknown" });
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

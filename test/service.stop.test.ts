import { describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { goLive } from "../src/commands/install.command.ts";
import { restartDashboardOrDefer } from "../src/server/dashboard.update.ts";
import { addStopLimit, isStoppedOnPurpose, loadAfreshOnce,refreshStaleService, removeServiceIfInstalled, restartServiceIfInstalled, serviceOp } from "../src/service/service.manager.ts";
import { darwinPlatform, linuxPlatform } from "../src/service/service.platform.ts";
import { plistPath, refreshedUnit, renderPlist, renderUnit, serviceEnv, systemdUnitPath } from "../src/service/service.units.ts";
import { win32Platform } from "../src/service/service.win32.ts";
import { crashVerdict, readStarts, recordStart } from "../src/update/update.crash.ts";
import { fakeDeps, LAUNCHCTL_RUNNING, seedLiveBinary } from "./service.fake.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly, scriptBin } from "./test.platform.ts";

useTempHome();
const PORT = 5757;
const VERSION = "3.36.0"; // test-only
const HOUR = 3_600_000;
const unix = posixOnly("launchd and systemd units");
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

describe("a stop or restart that is asked for", () => {
  const unitOf = { darwin: plistPath, linux: systemdUnitPath, win32: () => win32Platform("u", false).unitPath() };

  test("four quick restarts are never crashes, on any system", async () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      put(unitOf[platform](), "unit");
      const { deps, fake } = fakeDeps({ platform });
      const endAtKill: unknown[] = [];
      const run = deps.run;
      deps.run = async (argv) => {
        if (/kickstart|restart|\/End/.test(argv.join(" "))) endAtKill.push(readStarts().starts.at(-1)!.end);
        return await run(argv);
      };
      const now = Date.now();
      for (let i = 0; i < 4; i++) {
        recordStart(`${VERSION}-${platform}`, now + i); // the dashboard says nothing itself, as under /End
        await serviceOp("restart", PORT, deps);
      }
      const state = recordStart(`${VERSION}-${platform}`, now + 4);
      expect(state.starts.map((s) => s.end)).toEqual(["purpose", "purpose", "purpose", "purpose", undefined]);
      expect(endAtKill.length).toBeGreaterThan(0);
      expect(endAtKill.every((end) => end === "purpose")).toBe(true); // marked before the kill
      expect(fake.calls.length).toBeGreaterThan(0);
      const facts = { version: state.version, live: { version: state.version, at: new Date(now - HOUR).toISOString() }, previous: { version: "0.0.1" }, lastRun: null };
      expect(crashVerdict(state, facts, now + 5)).toBe(false);
    }
  });

  test("stop and the restart after an update mark too; start does not", async () => {
    put(plistPath(), "unit");
    const { deps } = fakeDeps();
    const last = () => readStarts().starts.at(-1)?.end;
    await serviceOp("stop", PORT, deps);
    expect(readStarts().starts).toEqual([]); // nothing recorded, nothing written
    recordStart(VERSION, 1);
    await serviceOp("start", PORT, deps);
    expect(last()).toBeUndefined();
    await serviceOp("stop", PORT, deps);
    expect(last()).toBe("purpose");
    await serviceOp("start", PORT, deps);
    recordStart(VERSION, 2);
    await restartServiceIfInstalled(deps);
    expect(last()).toBe("purpose");
  });
});

describe("stopped on purpose during an update", () => {
  const running = { code: 0, stdout: LAUNCHCTL_RUNNING, stderr: "" };

  test("`service stop` and uninstall count, however long ago; no marker does not", async () => {
    put(plistPath(), "unit");
    const { deps } = fakeDeps();
    expect(await isStoppedOnPurpose(deps)).toBe(false);
    for (const stop of [() => serviceOp("stop", PORT, deps), () => removeServiceIfInstalled(deps)]) {
      put(plistPath(), "unit");
      await stop();
      expect(await isStoppedOnPurpose(deps)).toBe(true);
    }
  });

  test("start and restart, asked for, take the marker away", async () => {
    put(plistPath(), "unit");
    const { deps } = fakeDeps();
    for (const again of [() => serviceOp("start", PORT, deps), () => serviceOp("restart", PORT, deps)]) {
      await serviceOp("stop", PORT, deps);
      await again();
      expect(await isStoppedOnPurpose(deps)).toBe(false);
    }
  });

  test("an update or install leaves a stopped service alone and keeps the marker", async () => {
    put(plistPath(), "unit");
    const { deps, fake } = fakeDeps();
    await serviceOp("stop", PORT, deps);
    fake.calls.length = 0;
    const install = await restartDashboardOrDefer(null, { openShells: async () => 0, restart: () => restartServiceIfInstalled(deps), mark: () => {} });
    expect(install.serviceRestarted).toBe(false);
    expect(fake.calls.filter((c) => !c.includes(" print "))).toEqual([]);
    expect(await isStoppedOnPurpose(deps)).toBe(true);
    rmSync(plistPath());
    expect(await restartServiceIfInstalled(deps)).toBe(false); // no service: as before
  });

  test("a marker beside a running service means nothing: restarted, marker removed", async () => {
    put(plistPath(), "unit");
    const { deps, fake } = fakeDeps();
    await serviceOp("stop", PORT, deps);
    fake.status = running; // started by hand with launchctl
    expect(await restartServiceIfInstalled(deps)).toBe(true);
    fake.status = { code: 113, stdout: "", stderr: "" };
    expect(await isStoppedOnPurpose(deps)).toBe(false);
  });

  unix.test("setup repair writes a stale unit of a stopped service and starts nothing", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const path = platform === "darwin" ? plistPath() : systemdUnitPath();
      const fresh = platform === "darwin" ? renderPlist() : renderUnit();
      const stale = platform === "darwin" ? fresh.replace(/(<key>PATH<\/key><string>)[^<]*/, "$1/usr/bin") : fresh.replace(/PATH=[^"\n]*/, "PATH=/usr/bin");
      put(path, stale);
      const { deps, fake } = fakeDeps({ platform });
      await serviceOp("stop", PORT, deps);
      fake.calls.length = 0;
      expect(await refreshStaleService(deps)).toBe("limit");
      expect(readFileSync(path, "utf8")).toBe(refreshedUnit(stale)!);
      expect(fake.calls.filter((c) => !/ (print|show) /.test(c))).toEqual(platform === "linux" ? ["systemctl --user daemon-reload"] : []);
    }
  });
});

unix.describe("after a crash loop", () => {
  test("systemd counts from zero before a start, and a reset that fails does not stop it", async () => {
    seedLiveBinary();
    put(systemdUnitPath(), "unit");
    const calls: string[] = [];
    const { deps } = fakeDeps({ platform: "linux", run: async (argv) => (calls.push(argv[2]!), { code: argv.includes("reset-failed") ? 1 : 0, stdout: "", stderr: "" }) });
    await serviceOp("start", PORT, deps);
    expect(calls.filter((c) => c !== "show")).toEqual(["reset-failed", "start"]);
  });
});

unix.describe("10 s to stop", () => {
  const PLIST_STOP = "<key>ExitTimeOut</key><integer>10</integer>";

  test("new units carry it", () => {
    expect(renderPlist()).toContain(PLIST_STOP);
    expect(renderUnit()).toMatch(/\[Service\][^[]*\nTimeoutStopSec=10\n/);
    for (const text of [renderPlist(), renderUnit()]) expect(refreshedUnit(text)).toBeNull();
  });

  test("an installed unit gets it once, inside the right section; the owner's own limit stays", () => {
    const env = { ...serviceEnv(), LANG: "x" };
    const plist = renderPlist(env, ["/b", "dashboard"], "/l");
    const old = plist.replace(`  ${PLIST_STOP}\n`, "");
    const fixed = refreshedUnit(old)!;
    expect(fixed).toBe(old.replace("</dict>\n</plist>", `  ${PLIST_STOP}\n</dict>\n</plist>`));
    expect(refreshedUnit(fixed)).toBeNull();
    const unit = renderUnit(env, ["/b", "dashboard"], "/l").replace("TimeoutStopSec=10\n", "");
    const fixedUnit = refreshedUnit(unit)!;
    expect(fixedUnit).toBe(unit.replace("[Service]\n", "[Service]\nTimeoutStopSec=10\n"));
    expect(refreshedUnit(fixedUnit)).toBeNull();
    expect(refreshedUnit(unit.replace("[Service]\n", "[Service]\nTimeoutStopSec=45\n"))).toBeNull();
    expect(refreshedUnit(old.replace("</dict>\n</plist>", "<key>ExitTimeOut</key><integer>45</integer>\n</dict>\n</plist>"))).toBeNull();
  });

  const running = { code: 0, stdout: LAUNCHCTL_RUNNING, stderr: "" };

  test("only the limit missing, macOS: written once, launchctl not asked, the dashboard not marked as ended", async () => {
    put(plistPath(), renderPlist().replace(PLIST_STOP, ""));
    recordStart(VERSION, 1);
    const { deps, fake } = fakeDeps({ status: running, supervised: true });
    expect(await refreshStaleService(deps)).toBe("limit");
    expect(readFileSync(plistPath(), "utf8")).toContain(PLIST_STOP);
    expect(await refreshStaleService(deps)).toBe(false);
    expect([fake.calls, fake.detached, fake.exits]).toEqual([[], [], []]);
    expect(readStarts().starts.at(-1)!.end).toBeUndefined();
  });

  test("only the limit missing, Linux: one daemon-reload, no restart; also before an update's restart", async () => {
    for (const write of [refreshStaleService, addStopLimit]) {
      put(systemdUnitPath(), renderUnit().replace("TimeoutStopSec=10\n", ""));
      const { deps, fake } = fakeDeps({ platform: "linux" });
      await write(deps);
      expect(readFileSync(systemdUnitPath(), "utf8")).toContain("TimeoutStopSec=10\n");
      expect(fake.calls).toEqual(["systemctl --user daemon-reload"]);
      fake.calls.length = 0;
      await write(deps);
      expect(fake.calls).toEqual([]);
    }
  });

  test("folders and limit missing: reloaded as before; before a restart only the limit is added", async () => {
    const old = renderPlist({ PATH: "/usr/bin", HOME: process.env.HOME! }, ["/b", "dashboard"], "/l").replace(PLIST_STOP, "").replace(/(<key>PATH<\/key><string>)[^<]*/, "$1/usr/bin");
    put(plistPath(), old);
    const { deps, fake } = fakeDeps();
    await addStopLimit(deps);
    expect(readFileSync(plistPath(), "utf8")).toContain("<key>PATH</key><string>/usr/bin</string>");
    expect(readFileSync(plistPath(), "utf8")).toContain(PLIST_STOP);
    expect(fake.calls).toEqual([]);
    expect(await refreshStaleService(deps)).toBe("folders");
    expect(fake.calls).toEqual(darwinPlatform(501).install().post.map((s) => s.argv.join(" ")));
  });

  test("before a restart: no service or an unreadable unit is no error", async () => {
    const { deps, fake } = fakeDeps();
    await addStopLimit(deps);
    mkdirSync(plistPath(), { recursive: true }); // a folder where the file should be: reading it fails
    const log = spyOn(console, "error").mockImplementation(() => {});
    await addStopLimit(deps);
    expect(log.mock.calls.length).toBe(1);
    log.mockRestore();
    expect(fake.calls).toEqual([]);
  });

  test.skipIf(process.platform !== "darwin")("an update that leaves the dashboard to its helper still adds the limit", async () => {
    put(plistPath(), renderPlist().replace(PLIST_STOP, ""));
    mkdirSync(join(process.env.HOME!, "download"));
    const dist = await scriptBin(join(process.env.HOME!, "download", "claude-manager"), 'console.log("1.2.3");\n');
    await goLive(dist, { link: false, dashboard: false });
    expect(readFileSync(plistPath(), "utf8")).toContain(PLIST_STOP);
  });

  test.skipIf(process.platform !== "darwin")("macOS accepts the patched file", async () => {
    const path = plistPath();
    put(path, refreshedUnit(renderPlist().replace(PLIST_STOP, "").replace(SPEED, ""))!);
    expect(readFileSync(path, "utf8")).toContain(SPEED.trim());
    expect(await Bun.spawn(["plutil", "-lint", path], { stdout: "ignore" }).exited).toBe(0);
  });
});

const SPEED = "  <key>ProcessType</key><string>Interactive</string>\n";

unix.describe("a plist without a process type is loaded afresh once", () => {
  /** As installed before the key existed, with a line of the owner's own. */
  const old = () => renderPlist().replace(SPEED, "").replace("</dict>\n</plist>", "  <key>Nice</key><integer>1</integer>\n</dict>\n</plist>");
  const patched = (text: string) => text.replace("</dict>\n</plist>", `${SPEED}</dict>\n</plist>`);
  const argvs = (steps: { argv: string[] }[]) => steps.map((s) => s.argv.join(" "));
  const reload = () => argvs(darwinPlatform(501).install().post);
  const plain = () => argvs(darwinPlatform(501).restart().post);
  const ways = [(d: Parameters<typeof restartServiceIfInstalled>[0]) => restartServiceIfInstalled(d), (d: Parameters<typeof restartServiceIfInstalled>[0]) => serviceOp("restart", PORT, d)];
  const acted = (calls: string[]) => calls.filter((c) => !c.startsWith("launchctl print "));

  test("by an update's restart and by `service restart`; the next one is a plain restart", async () => {
    for (const restart of ways) {
      const before = old();
      put(plistPath(), before);
      const { deps, fake } = fakeDeps();
      await restart(deps);
      expect(readFileSync(plistPath(), "utf8")).toBe(patched(before));
      expect(acted(fake.calls)).toEqual(reload());
      fake.calls.length = 0;
      await restart(deps);
      expect(readFileSync(plistPath(), "utf8")).toBe(patched(before));
      expect(acted(fake.calls)).toEqual(plain());
    }
  });

  test("a supervised dashboard hands the reload to the detached shell", async () => {
    for (const restart of ways) {
      put(plistPath(), old());
      const { deps, fake } = fakeDeps({ supervised: true });
      await restart(deps);
      expect(fake.detached).toEqual([darwinPlatform(501).install().post]);
      expect(acted(fake.calls)).toEqual([]);
    }
  });

  test("a process type the owner wrote stays, with a plain restart", async () => {
    const own = patched(old()).replace("Interactive", "Background");
    for (const restart of ways) {
      put(plistPath(), own);
      const { deps, fake } = fakeDeps();
      await restart(deps);
      expect(readFileSync(plistPath(), "utf8")).toBe(own);
      expect(acted(fake.calls)).toEqual(plain());
    }
  });

  test("writing the stop limit adds no key, so the next restart still loads it afresh", async () => {
    const before = old().replace("  <key>ExitTimeOut</key><integer>10</integer>\n", "");
    for (const write of [refreshStaleService, addStopLimit]) {
      put(plistPath(), before);
      const { deps, fake } = fakeDeps();
      await write(deps);
      expect(readFileSync(plistPath(), "utf8")).toContain("ExitTimeOut");
      expect(readFileSync(plistPath(), "utf8")).not.toContain("ProcessType");
      expect(fake.calls).toEqual([]);
    }
  });

  test("a service stopped on purpose is not written", async () => {
    put(plistPath(), old());
    const { deps, fake } = fakeDeps();
    await serviceOp("stop", PORT, deps);
    fake.calls.length = 0;
    const before = readFileSync(plistPath(), "utf8");
    expect(await restartServiceIfInstalled(deps)).toBe(false);
    expect(readFileSync(plistPath(), "utf8")).toBe(before);
    expect(acted(fake.calls)).toEqual([]);
  });

  test("a plist that cannot be read gets today's restart", async () => {
    mkdirSync(plistPath(), { recursive: true }); // a folder where the file should be
    const log = spyOn(console, "error").mockImplementation(() => {});
    const { deps, fake } = fakeDeps();
    expect(await restartServiceIfInstalled(deps)).toBe(true);
    expect(acted(fake.calls)).toEqual(plain());
    expect(log.mock.calls.length).toBe(1);
    log.mockRestore();
  });

  /** What `launchctl print` answers for the job; LAUNCHCTL_RUNNING reports `JOB_PID`. */
  const JOB_PID = 4242;
  const job = { code: 0, stdout: LAUNCHCTL_RUNNING, stderr: "" };

  test("the job's own start loads it afresh, once, and is no crash", async () => {
    const before = old();
    put(plistPath(), before);
    recordStart(VERSION, 1);
    const { deps, fake } = fakeDeps({ supervised: true, status: job });
    expect(await loadAfreshOnce(deps, JOB_PID)).toBe(true);
    expect(readFileSync(plistPath(), "utf8")).toBe(patched(before));
    expect(fake.detached).toEqual([darwinPlatform(501).install().post]);
    expect(acted(fake.calls)).toEqual([]);
    expect(readStarts().starts.at(-1)!.end).toBe("purpose");
    fake.calls.length = 0;
    fake.detached.length = 0;
    expect(await loadAfreshOnce(deps, JOB_PID)).toBe(false);
    expect([fake.calls, fake.detached]).toEqual([[], []]);
  });

  test("another program with the marker, or launchctl not answering, changes nothing", async () => {
    for (const [status, pid] of [[job, JOB_PID + 1], [{ code: 113, stdout: "", stderr: "" }, JOB_PID]] as const) {
      const before = old();
      put(plistPath(), before);
      const { deps, fake } = fakeDeps({ supervised: true, status });
      expect(await loadAfreshOnce(deps, pid)).toBe(false);
      expect(readFileSync(plistPath(), "utf8")).toBe(before);
      expect(fake.detached).toEqual([]);
    }
  });

  test("only a supervised Mac dashboard with a plist lacking the key does it", async () => {
    const own = patched(old()).replace("Interactive", "Background");
    const cases = [
      [{ supervised: false }, old()],
      [{ platform: "linux" as const }, old()],
      [{ platform: "win32" as const }, old()],
      [{}, own],
      [{}, null],
    ] as const;
    const log = spyOn(console, "error").mockImplementation(() => {});
    for (const [over, text] of cases) {
      rmSync(plistPath(), { force: true });
      if (text !== null) put(plistPath(), text);
      const { deps, fake } = fakeDeps({ supervised: true, status: job, ...over });
      expect(await loadAfreshOnce(deps, JOB_PID)).toBe(false);
      if (text !== null) expect(readFileSync(plistPath(), "utf8")).toBe(text);
      expect([fake.calls, fake.detached]).toEqual([[], []]);
    }
    expect(log.mock.calls).toEqual([]);
    log.mockRestore();
  });

  // root writes a read-only file anyway
  test.skipIf(process.getuid?.() === 0)("a plist that cannot be written: no reload, one line, and a plain restart", async () => {
    const before = old();
    put(plistPath(), before);
    chmodSync(plistPath(), 0o444);
    const log = spyOn(console, "error").mockImplementation(() => {});
    const own = fakeDeps({ supervised: true, status: job });
    expect(await loadAfreshOnce(own.deps, JOB_PID)).toBe(false);
    expect([own.fake.detached, log.mock.calls.length]).toEqual([[], 1]);
    for (const restart of ways) {
      log.mockClear();
      const { deps, fake } = fakeDeps();
      await restart(deps);
      expect(acted(fake.calls)).toEqual(plain());
      expect(log.mock.calls.length).toBe(1);
    }
    expect(readFileSync(plistPath(), "utf8")).toBe(before);
    log.mockRestore();
    chmodSync(plistPath(), 0o600);
  });

  test("Linux keeps its unit and its calls", async () => {
    const unit = renderUnit();
    for (const restart of ways) {
      put(systemdUnitPath(), unit);
      const { deps, fake } = fakeDeps({ platform: "linux" });
      await restart(deps);
      expect(readFileSync(systemdUnitPath(), "utf8")).toBe(unit);
      expect(fake.calls.filter((c) => !c.includes(" show "))).toEqual(argvs(linuxPlatform().restart().post));
    }
  });
});

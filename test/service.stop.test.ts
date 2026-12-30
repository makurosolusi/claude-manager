import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { goLive } from "../src/commands/install.command.ts";
import { restartDashboardOrDefer } from "../src/server/dashboard.update.ts";
import { addStopLimit, isStoppedOnPurpose, refreshStaleService, removeServiceIfInstalled, restartServiceIfInstalled, serviceOp } from "../src/service/service.manager.ts";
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
    expect(fake.calls.map((c) => c.split(" ")[1])).toEqual(["bootout", "bootstrap"]);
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
    put(path, refreshedUnit(renderPlist().replace(PLIST_STOP, ""))!);
    expect(await Bun.spawn(["plutil", "-lint", path], { stdout: "ignore" }).exited).toBe(0);
  });
});

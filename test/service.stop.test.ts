import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { refreshStaleService, restartServiceIfInstalled, serviceOp } from "../src/service/service.manager.ts";
import { plistPath, refreshedUnit, renderPlist, renderUnit, serviceEnv, systemdUnitPath } from "../src/service/service.units.ts";
import { win32Platform } from "../src/service/service.win32.ts";
import { crashVerdict, readStarts, recordStart } from "../src/update/update.crash.ts";
import { fakeDeps, seedLiveBinary } from "./service.fake.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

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
    recordStart(VERSION, 2);
    await restartServiceIfInstalled(deps);
    expect(last()).toBe("purpose");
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

  test("setup repair writes and reloads it once", async () => {
    put(plistPath(), renderPlist().replace(PLIST_STOP, ""));
    const { deps, fake } = fakeDeps();
    expect(await refreshStaleService(deps)).toBe(true);
    expect(readFileSync(plistPath(), "utf8")).toContain(PLIST_STOP);
    expect(fake.calls.map((c) => c.split(" ")[1])).toEqual(["bootout", "bootstrap"]);
    expect(await refreshStaleService(deps)).toBe(false);
  });

  test.skipIf(process.platform !== "darwin")("macOS accepts the patched file", async () => {
    const path = plistPath();
    put(path, refreshedUnit(renderPlist().replace(PLIST_STOP, ""))!);
    expect(await Bun.spawn(["plutil", "-lint", path], { stdout: "ignore" }).exited).toBe(0);
  });
});

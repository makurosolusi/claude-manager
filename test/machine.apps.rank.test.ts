import { describe, expect, test } from "bun:test";
import type { AppActivity } from "../src/machine/apps.activity.ts";
import { groupApps } from "../src/machine/apps.group.ts";
import type { LsApp, TopMem } from "../src/machine/apps.parse.ts";
import { protectedReason } from "../src/machine/apps.protect.ts";
import { extraWorkers, freedBytes, rankApps } from "../src/machine/apps.score.ts";
import type { PsRow } from "../src/machine/process.scan.ts";
import { BYTES_PER_WORKER, WORKERS_MAX } from "../src/policy/worker.governor.ts";

// test-only: every app, process and number below is made up; nothing is read from or signalled on this computer.
const NOW = 1_800_000_000_000;
const GB = 1024 ** 3;
const MIN = 60_000;
const app = (pid: number, name: string, over: Partial<LsApp> = {}): LsApp => ({ asn: `0x0-0x${pid.toString(16)}`, name, bundleId: `com.test.${name.toLowerCase().replace(/\W/g, "")}`, bundlePath: `/Applications/${name}.app`, execPath: `/Applications/${name}.app/Contents/MacOS/${name}`, pid, type: "Foreground", ...over });
const row = (pid: number, ppid: number, command: string, over: Partial<PsRow> = {}): PsRow => ({ pid, ppid, uid: 501, ageSec: 36_000, rssKb: 1000, cpu: 0, stat: "S", tty: "??", command, ...over });
const mem = (gb: number, cmprs = 0): TopMem => ({ footprintBytes: gb * GB, compressedBytes: cmprs * GB });
const MACHINE = { availableBytes: BYTES_PER_WORKER, load1: 0.5, cores: 8 }; // memory-bound: cap 1
const CTX = { frontAsn: null, selfPids: [900] };
const idleFor = (min: number, asn: string): AppActivity => ({ since: NOW - 10 * 3_600_000, last: NOW, lastFront: { [asn]: NOW - min * MIN } });

describe("groupApps", () => {
  const apps = [app(10, "Chrome"), app(20, "Safari")];
  const rows = [
    row(10, 1, "/Applications/Chrome.app/Contents/MacOS/Chrome"),
    row(11, 10, "/Applications/Chrome.app/Contents/Frameworks/Helper (Renderer)"),
    row(12, 1, "/Applications/Chrome.app/Contents/XPCServices/Net"), // parent gone: grouped by its bundle path
    row(13, 11, "/usr/libexec/something"), // grandchild: grouped by the parent chain
    row(21, 20, "/System/Library/Frameworks/WebKit/WebContent"), // child of Safari
    row(30, 1, "/usr/sbin/cfprefsd"), // no app
  ];
  test("helpers join their app by pid, bundle path or parent chain; strangers are dropped", () => {
    const m = new Map([[10, mem(1)], [11, mem(0.5)], [12, mem(0.25)]]);
    const g = groupApps(apps, rows, m);
    expect(g.map((x) => [x.app.name, x.rows.map((r) => r.pid)])).toEqual([["Chrome", [10, 11, 12, 13]], ["Safari", [21]]]);
    expect(g[0]!.footprintBytes).toBe(1.75 * GB + 1000 * 1024);
    expect(g[0]!.metric).toBe("footprint");
  });
  test("without top figures the rss is used and says so", () => {
    expect(groupApps(apps, rows, new Map())[0]!.metric).toBe("rss");
  });
});

describe("protectedReason: one case per rule", () => {
  const g = (a: LsApp, rows: PsRow[]) => groupApps([a], rows, new Map())[0]!;
  const chrome = app(10, "Chrome");
  const plain = [row(10, 1, chrome.execPath)];
  test("a plain foreground app is not protected", () => expect(protectedReason(g(chrome, plain), CTX)).toBeNull());
  test("menu-bar and background apps", () => expect(protectedReason(g(app(10, "Bar", { type: "UIElement" }), plain), CTX)).toBe("menu-bar or background app"));
  test("macOS system paths", () => expect(protectedReason(g(app(10, "Dock", { bundlePath: "/System/Library/CoreServices/Dock.app" }), plain), CTX)).toBe("part of macOS"));
  test.each([["Chrome Remote Desktop"], ["TeamViewer"], ["AnyDesk"], ["Screen Sharing"]])("remote access: %s", (name) =>
    expect(protectedReason(g(app(10, name), plain), CTX)).toBe("remote access to this Mac"));
  test("a member running ssh or sshd", () =>
    expect(protectedReason(g(chrome, [...plain, row(11, 10, "/usr/bin/ssh host")]), CTX)).toBe("remote access to this Mac"));
  test("a member running Claude Code", () =>
    expect(protectedReason(g(chrome, [...plain, row(11, 10, "/Users/x/.local/bin/claude --resume")]), CTX)).toBe("hosts Claude Code"));
  test("claude-manager itself", () => {
    expect(protectedReason(g(chrome, [...plain, row(900, 10, "bun x")]), CTX)).toBe("runs claude-manager");
    expect(protectedReason(g(chrome, [...plain, row(11, 10, "bun /opt/claude-manager/src/cli.ts host serve")]), CTX)).toBe("runs claude-manager");
  });
  test("the Claude app", () => expect(protectedReason(g(app(10, "Claude", { bundleId: "com.anthropic.claudefordesktop" }), plain), CTX)).toBe("the Claude app"));
  test("a terminal with a session open", () => expect(protectedReason(g(chrome, [...plain, row(11, 10, "-zsh", { tty: "ttys001" })]), CTX)).toBe("has a terminal session open"));
  test("the frontmost app", () => expect(protectedReason(g(chrome, plain), { ...CTX, frontAsn: chrome.asn })).toBe("in front right now"));
});

describe("scoring", () => {
  test("freed bytes count the compressed part at the compressor's ratio", () => {
    const g = groupApps([app(10, "A")], [row(10, 1, "/Applications/A.app/x")], new Map([[10, mem(3, 2)]]))[0]!;
    expect(freedBytes(g, 2)).toBe(2 * GB); // 1 GB resident + 2 GB / 2
    expect(freedBytes(g, 1)).toBe(3 * GB);
  });
  test("extra workers: the governor's cap with and without the memory", () => {
    expect(extraWorkers(MACHINE, 0)).toBe(0);
    expect(extraWorkers(MACHINE, 2 * BYTES_PER_WORKER)).toBe(2);
    expect(extraWorkers({ ...MACHINE, load1: 11.9 }, 4 * GB)).toBe(0); // load-bound: memory alone doesn't help
  });
  test("suggests the idle heavy app, ranks by score, explains it, and spares the protected ones", () => {
    const apps = [app(10, "Xcode"), app(20, "Slack"), app(30, "Tiny"), app(40, "Fresh"), app(50, "Remote Desktop Viewer")];
    const rows = apps.map((a) => row(a.pid, 1, a.execPath, { ageSec: 10 * 3600 }));
    const m = new Map([[10, mem(2)], [20, mem(1)], [30, mem(0.1)], [40, mem(3)], [50, mem(4)]]);
    const act: AppActivity = { since: NOW - 10 * 3_600_000, last: NOW, lastFront: { [apps[0]!.asn]: NOW - 180 * MIN, [apps[1]!.asn]: NOW - 60 * MIN, [apps[2]!.asn]: NOW - 180 * MIN, [apps[3]!.asn]: NOW - 5 * MIN } };
    const out = rankApps(groupApps(apps, rows, m), CTX, act, MACHINE, 1, NOW);
    expect(out.filter((r) => r.suggest).map((r) => r.name)).toEqual(["Xcode", "Slack"]); // Tiny frees <300 MB, Fresh used 5 min ago
    expect(out[0]!.suggest!.why).toBe("Xcode · 2.0 GB · not used for 3 h");
    expect(out[0]!.suggest!.extraWorkers).toBe(WORKERS_MAX - 1); // 2 GB more lifts the cap from 1 to the hard maximum
    expect(out.find((r) => r.name === "Remote Desktop Viewer")).toMatchObject({ protected: "remote access to this Mac", suggest: null });
  });
  test("no sampling yet, or the app younger than the idle window: nothing is suggested", () => {
    const a = app(10, "Xcode");
    const g = groupApps([a], [row(10, 1, a.execPath, { ageSec: 5 * 60 })], new Map([[10, mem(2)]]));
    expect(rankApps(g, CTX, null, MACHINE, 1, NOW)[0]).toMatchObject({ idleMin: null, suggest: null });
    expect(rankApps(g, CTX, idleFor(500, a.asn), MACHINE, 1, NOW)[0]!.suggest).toBeNull(); // running for 5 min only
  });
  test("at most five suggestions", () => {
    const apps = Array.from({ length: 8 }, (_, i) => app(10 + i, `App${i}`));
    const rows = apps.map((a) => row(a.pid, 1, a.execPath));
    const m = new Map(apps.map((a, i): [number, TopMem] => [a.pid, mem(1 + i)]));
    const act: AppActivity = { since: NOW - 10 * 3_600_000, last: NOW, lastFront: {} };
    const out = rankApps(groupApps(apps, rows, m), CTX, act, MACHINE, 1, NOW);
    expect(out.filter((r) => r.suggest)).toHaveLength(5);
    expect(out[0]!.name).toBe("App7");
  });
});

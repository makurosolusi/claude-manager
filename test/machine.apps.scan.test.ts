import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readActivity, sampleFront } from "../src/machine/apps.activity.ts";
import { resetAppsCache, scanApps } from "../src/machine/apps.scan.ts";
import type { PsRow } from "../src/machine/process.scan.ts";
import { runningFilePath } from "../src/policy/worker.governor.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeAppsModule } from "../src/server/apps.api.ts";
import { createMachineNow } from "../src/server/machine.now.ts";
import type { AppsView, SystemView } from "../src/server/machine.types.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { LSAPPINFO, TOP } from "./machine.apps.fixtures.ts";
import { useTempHome } from "./test.home.ts";

// test-only: fake tool output and fake ps rows; no tool is spawned and no process is touched.
const home = useTempHome();
const NOW = 1_800_000_000_000;
const GB = 1024 ** 3;
// 30,000 free + inactive pages of 16 KiB = 469 MiB available: one worker's worth, so the cap is memory-bound and closing Chrome raises it.
const VM = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 20000.\nPages inactive: 10000.\nPages speculative: 0.\nPages purgeable: 0.\nPages stored in compressor: 300000.\nPages occupied by compressor: 100000.\n";
const ps = (pid: number, command: string, over: Partial<PsRow> = {}): PsRow => ({ pid, ppid: 1, uid: 501, ageSec: 36_000, rssKb: 100, cpu: 0, stat: "S", tty: "??", command, ...over });
const ROWS = { supported: true, rows: [ps(169, "/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow"), ps(394, "/usr/sbin/universalaccessd"), ps(500, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), ps(501, "/Applications/Google Chrome.app/Contents/Helper")] };
const calls: string[][] = [];
const run = (front = "ASN:0x0-0x2002:\n", over: Record<string, string | Error> = {}) => async (argv: string[]) => {
  calls.push(argv);
  const out = over[argv.join(" ")] ?? { "lsappinfo list": LSAPPINFO, "lsappinfo front": front, vm_stat: VM }[argv.join(" ")] ?? (argv[0] === "top" ? TOP : "");
  if (out instanceof Error) throw out;
  return out;
};
const idle = { since: NOW - 10 * 3_600_000, last: NOW, lastFront: {} };
const base = { now: () => NOW, platform: "darwin", run: run(), rows: async () => ROWS, activity: () => idle, load: () => ({ load1: 0.5, cores: 8 }), cpu: async () => null, running: () => 0, selfPids: [1] };

beforeEach(() => { resetAppsCache(); calls.length = 0; setPrivacy(false); });

describe("scanApps", () => {
  test("suggests the idle app with its reason and the workers it would allow", async () => {
    const v = await scanApps(base);
    const chrome = v.apps.find((a) => a.name === "Google Chrome")!;
    expect(chrome.procs).toBe(2);
    expect(chrome.suggest?.why).toMatch(/^Google Chrome · 2\.0 GB · not used for 10 h$/);
    expect(chrome.suggest!.extraWorkers).toBeGreaterThanOrEqual(1);
    expect(v.apps.filter((a) => a.protected).map((a) => a.name)).toEqual(["loginwindow", "universalaccessd"]);
    expect(v).toMatchObject({ supported: true, metric: "footprint", ratio: 3 });
    expect(calls.some((c) => c[0] === "top" && c.join(" ") === "top -l 1 -stats pid,mem,cmprs")).toBe(true);
  });

  test("idle cores raise the cap a long load queue would hold at one", async () => {
    const roomy = run("ASN:0x0-0x2002:\n", { vm_stat: VM.replace("Pages free: 20000.", "Pages free: 200000.") });
    const of = async (cpu: number | null) => {
      resetAppsCache();
      return (await scanApps({ ...base, run: roomy, load: () => ({ load1: 11, cores: 8 }), cpu: async () => cpu })).cap;
    };
    expect(await of(null)).toBe(1);
    expect(await of(20)).toBe(4);
  });

  test("the list's limit is the Machine card's for the same numbers, counting the running helpers", async () => {
    mkdirSync(dirname(runningFilePath("mine")), { recursive: true });
    writeFileSync(runningFilePath("mine"), JSON.stringify({ running: [{ id: "a", t: NOW }, { id: "b", t: NOW }] }));
    const fourGb = run("ASN:0x0-0x2002:\n", { vm_stat: VM.replace("Pages free: 20000.", "Pages free: 252144.") });
    const list = await scanApps({ ...base, run: fourGb, load: () => ({ load1: 14, cores: 8 }), cpu: async () => 75, running: undefined });
    const system: SystemView = {
      platform: "darwin", cpus: 8, load: [14, 0, 0], cpuPct: 75, sampledAt: "", errors: [], disks: [],
      mem: { totalBytes: 16 * GB, availableBytes: 4 * GB, pressure: "normal", swapUsedBytes: 0, swapTotalBytes: 0 },
    };
    const card = await createMachineNow({ system: async () => system, rows: async () => ({ supported: true, rows: [] }), classify: async () => [], now: () => NOW })("mine");
    expect([list.cap, card.helpers.fit]).toEqual([4, 4]);
  });

  test("the frontmost app is never suggested", async () => {
    const v = await scanApps({ ...base, run: run("ASN:0x0-0x1b01b:\n") });
    expect(v.apps.find((a) => a.name === "Google Chrome")).toMatchObject({ protected: "in front right now", suggest: null });
  });

  test("results are cached for 30 s", async () => {
    await scanApps(base);
    const n = calls.length;
    await scanApps({ ...base, now: () => NOW + 29_000 });
    expect(calls.length).toBe(n);
    await scanApps({ ...base, now: () => NOW + 31_000 });
    expect(calls.length).toBeGreaterThan(n);
  });

  test.each([
    ["top gives nothing readable", { "top -l 1 -stats pid,mem,cmprs": "garbage" }],
    ["lsappinfo gives nothing readable", { "lsappinfo list": "garbage" }],
    ["vm_stat gives nothing readable", { vm_stat: "garbage" }],
  ])("fails closed when %s", async (_n, over) => {
    const v = await scanApps({ ...base, run: run("ASN:0x0-0x2002:\n", over) });
    expect(v.apps).toEqual([]);
    expect(v.error).toContain("Nothing is suggested");
  });

  test("a failing tool or ps fails closed with a plain message", async () => {
    expect((await scanApps({ ...base, run: run("", { "lsappinfo list": new Error("exit 1") }) })).error).toContain("exit 1");
    resetAppsCache();
    const v = await scanApps({ ...base, rows: async () => ({ supported: true, rows: [], error: "process scan: ps failed" }) });
    expect(v).toMatchObject({ apps: [], error: expect.stringContaining("ps failed") });
  });

  test("other platforms are not supported yet", async () => {
    for (const platform of ["linux", "win32"]) {
      resetAppsCache();
      expect(await scanApps({ ...base, platform })).toMatchObject({ supported: false, apps: [] });
    }
    expect(calls).toEqual([]);
  });
});

describe("sampleFront", () => {
  const path = () => join(home.home, "app-activity.json");
  test("records the front app and keeps the history while samples are close", async () => {
    expect(await sampleFront(NOW, { run: run("ASN:0x0-0xa:\n"), platform: "darwin", path: path() })).toBe(true);
    await sampleFront(NOW + 60_000, { run: run("ASN:0x0-0xb:\n"), platform: "darwin", path: path() });
    expect(readActivity(path())).toEqual({ since: NOW, last: NOW + 60_000, lastFront: { "0x0-0xa": NOW, "0x0-0xb": NOW + 60_000 } });
  });
  test("a long gap restarts the history instead of guessing", async () => {
    await sampleFront(NOW, { run: run("ASN:0x0-0xa:\n"), platform: "darwin", path: path() });
    const later = NOW + 3_600_000;
    await sampleFront(later, { run: run("ASN:0x0-0xb:\n"), platform: "darwin", path: path() });
    expect(readActivity(path())).toEqual({ since: later, last: later, lastFront: { "0x0-0xb": later } });
  });
  test("an unreadable answer records no app; not macOS does nothing", async () => {
    await sampleFront(NOW, { run: run("nope"), platform: "darwin", path: path() });
    expect(readActivity(path())?.lastFront).toEqual({});
    expect(await sampleFront(NOW, { run: run(), platform: "linux", path: join(home.home, "other.json") })).toBe(false);
    expect(readActivity(join(home.home, "other.json"))).toBeNull();
  });
});

describe("GET /api/machine/apps", () => {
  const TOKEN = "t".repeat(64); // test-only token
  const session = { token: TOKEN, readOnly: false };
  const view: AppsView = { supported: true, apps: [], availableBytes: 1, cap: 1, ratio: 1, activitySince: null, metric: "footprint", scannedAt: "x" };
  const mod = makeAppsModule(async () => view);
  const get = (headers: Record<string, string> = { "x-cm-token": TOKEN }) => new Request("http://127.0.0.1:5757/api/machine/apps", { headers });
  const read = (req: Request, s: typeof session | undefined = session) => mod.read(new Database(":memory:"), new URL(req.url), req, s) as Promise<Response>;

  test("the owner reads it", async () => {
    const res = await read(get());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ supported: true });
  });
  test("no token, a wrong token and a read-only dashboard get 403; a manager reads it", async () => {
    expect((await read(get({}))).status).toBe(403);
    expect((await read(get({ "x-cm-token": "x".repeat(64) }))).status).toBe(403);
    expect((await read(get(), { token: null, readOnly: true } as never)).status).toBe(403);
    const agent = get();
    markActor(agent, "manager:abc");
    expect((await read(agent)).status).toBe(200);
  });
  test("privacy mode answers an empty list without scanning", async () => {
    let scans = 0;
    setPrivacy(true);
    const res = await makeAppsModule(async () => (scans++, view)).read(new Database(":memory:"), new URL("http://127.0.0.1/api/machine/apps"), get(), session) as Response;
    expect(await res.json()).toMatchObject({ apps: [], privacy: true });
    expect(scans).toBe(0);
    setPrivacy(false);
  });
  test("it is not a write route", () => expect(mod.isWrite("POST", "/api/machine/apps")).toBe(false));
});

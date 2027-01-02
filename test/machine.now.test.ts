import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PsRow, RowsResult } from "../src/machine/process.scan.ts";
import { runningFilePath } from "../src/policy/worker.governor.ts";
import { heldFilePath } from "../src/policy/worker.held.ts";
import { machineModule, makeMachineModule, type MachineDeps } from "../src/server/machine.api.ts";
import { createMachineNow, programName, PROCS_CACHE_MS, type NowDeps } from "../src/server/machine.now.ts";
import type { MachineNow, ProcRow, SystemView } from "../src/server/machine.types.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const GB = 1024 ** 3;
const MB = 1024 ** 2;

const sys = (free: number, load: number, cpuPct: number | null = null): SystemView => ({
  platform: "darwin", cpus: 8, load: [load, 0, 0], cpuPct,sampledAt: "", errors: [], disks: [],
  mem: { totalBytes: 16 * GB, availableBytes: free, pressure: "normal", swapUsedBytes: 0, swapTotalBytes: 0 },
});
const row = (pid: number, ppid: number, command: string, cpu = 0, rssKb = 0): PsRow =>
  ({ pid, ppid, command, cpu, rssKb, uid: process.getuid?.() ?? 0, stat: "S", tty: "??" }) as PsRow;
const read = (deps: NowDeps, chat: string | null = null) =>
  createMachineNow({ system: async () => sys(3 * GB, 2), rows: async () => ({ supported: true, rows: [] }), classify: async () => [], now: () => NOW, ...deps })(chat);
const write = (path: string, body: unknown) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(body));
};
const running = (chat: string, n: number) => write(runningFilePath(chat), { running: Array.from({ length: n }, (_, i) => ({ id: `w${i}`, t: NOW })) });
const held = (chat: string, last: number) => write(heldFilePath(chat), { since: last, last, availableBytes: GB, memoryBound: true });

describe("helpers", () => {
  test("how many fit and what limits it, by the governor's own rule", async () => {
    const of = async (free: number, load: number) => {
      const { fit, limit } = (await read({ system: async () => sys(free, load) })).helpers;
      return [fit, limit];
    };
    expect(await of(3 * GB, 9.2)).toEqual([2, "processor"]);
    expect(await of(900 * MB, 2)).toEqual([2, "memory"]);
    expect(await of(200 * MB, 2)).toEqual([1, "memory-short"]);
    expect(await of(3 * GB, 2)).toEqual([4, "most"]);
  });

  test("idle cores count beside this chat's running helpers; an unread processor changes nothing", async () => {
    running("mine", 2);
    const of = async (cpuPct: number | null) => {
      const { fit, limit, here } = (await read({ system: async () => sys(4 * GB, 10, cpuPct) }, "mine")).helpers;
      return [fit, limit, here];
    };
    expect(await of(53)).toEqual([4, "most", 2]);
    expect(await of(null)).toEqual([2, "processor", 2]);
  });

  test("off macOS the governor's own memory readings decide, not the page's", async () => {
    const of = async (platform: SystemView["platform"], mem: Partial<SystemView["mem"]>, own: ReturnType<NonNullable<NowDeps["memory"]>>) => {
      const s = sys(3 * GB, 2);
      const { fit, limit } = (await read({ system: async () => ({ ...s, platform, mem: { ...s.mem, ...mem } }), memory: () => own })).helpers;
      return [fit, limit];
    };
    expect(await of("other", { availableBytes: null }, { availableBytes: 200 * MB, pressure: "unknown" })).toEqual([1, "memory-short"]);
    expect(await of("other", { availableBytes: null }, { availableBytes: 500 * MB, pressure: "unknown" })).toEqual([1, "memory"]);
    expect(await of("linux", { pressure: "critical" }, { availableBytes: 3 * GB, pressure: "unknown" })).toEqual([4, "most"]);
    expect(await of("darwin", {}, { availableBytes: 200 * MB, pressure: "critical" })).toEqual([4, "most"]);
  });

  test("this chat's and the others' running helpers, and a hold of the last 10 minutes only", async () => {
    running("mine", 1);
    running("other", 2);
    held("mine", NOW - 5 * 60_000);
    expect((await read({}, "mine")).helpers).toMatchObject({ here: 1, elsewhere: 2, held: { at: new Date(NOW - 300_000).toISOString(), by: "memory" } });
    held("mine", NOW - 20 * 60_000);
    expect((await read({}, "mine")).helpers.held).toBeNull();
  });

  test("a chat that is missing, unknown or not an id has no helpers here", async () => {
    running("mine", 1);
    for (const chat of [null, "../mine", "nobody", ""]) {
      expect((await read({}, chat)).helpers).toMatchObject({ here: 0, held: null, elsewhere: 1 });
    }
  });
});

describe("who uses it", () => {
  test("a program's name never carries a path or an argument", async () => {
    const files = new Set(["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/opt/my tools/bin/run"]);
    const name = (c: string) => programName(c, async (p) => files.has(p));
    expect(await name("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --token abc")).toBe("Google Chrome");
    expect(await name("/opt/my tools/bin/run /secret/file")).toBe("run");
    expect(await name("/gone/bin/tool --password x")).toBe("tool");
    expect(await name("node /home/x/script.js")).toBe("node");
    expect(await name("-zsh")).toBe("zsh");
    expect(await name("[kworker/0:1]")).toBe("kworker");
    expect(await name("(tsc)")).toBe("tsc");
    expect(await name("(Google Chrome Helper)")).toBe("Google Chrome Helper");
    expect(await name("(Google Chrome Helper (Renderer))")).toBe("Google Chrome Helper (Renderer)");
    expect(await name("(Google Chrome He")).toBe("Google");
    expect(await name("()")).toBe("");
  });

  test("the real look at a path finds a file with spaces in it, not a folder or a missing one", async () => {
    const dir = join(tmpdir(), "my tools");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "my run"), "");
    expect(await programName(`${dir}/my run --token abc`)).toBe("my run");
    // No prefix is a file (the folder included): the first word is the path.
    expect(await programName(`${dir}/gone run`)).toBe("my");
  });

  test("one reading looks at each path once, also when commands differ only in arguments", async () => {
    const looked: string[] = [];
    await read({
      rows: async () => ({ supported: true, rows: [row(60, 1, "/x/my app --a", 80), row(61, 1, "/x/my app --b", 80)] }),
      isFile: async (p) => { looked.push(p); return p === "/x/my app"; },
    });
    expect(looked).toEqual(["/x/my", "/x/my app"]);
  });

  const rows = [row(10, 1, "claude", 80, 500), row(11, 10, "bun test", 160, 900), row(20, 1, "/usr/bin/vim secret.txt", 40, 100), row(21, 1, "idle", 1, 0)];
  const classed = [{ pid: 10, cls: "manager", killable: false } as ProcRow];

  test("processor share is of all cores, below a manager is the managers', under 1% is left out", async () => {
    const out = await read({ rows: async () => ({ supported: true, rows }), classify: async () => classed, isFile: async () => false });
    expect(out.top).toEqual({
      cpu: [{ who: { group: "managers" }, pct: 30 }, { who: { name: "vim" }, pct: 5 }],
      memory: [{ who: { group: "managers" } }, { who: { name: "vim" } }],
    });
    expect(JSON.stringify(out)).not.toContain("secret");
  });

  test("a program named claude-manager is the same entry as the group self", async () => {
    const out = await read({
      rows: async () => ({ supported: true, rows: [row(30, 1, "own", 80), row(31, 1, "/x/bin/Claude-Manager serve", 40)] }),
      classify: async () => [{ pid: 30, cls: "mcp-orphan", killable: false } as ProcRow],
      isFile: async () => false,
    });
    expect(out.top!.cpu).toEqual([{ who: { group: "self" }, pct: 15 }]);
  });

  test("the programs of one part of macOS are one entry, added up before the top three", async () => {
    const parts = [
      row(40, 1, "/System/Library/CoreServices/RemoteManagement/ScreensharingAgent.bundle/Contents/MacOS/ScreensharingAgent", 40),
      row(41, 1, "/usr/libexec/replayd", 32),
      row(42, 1, "/System/Library/CoreServices/RemoteManagement/screensharingd.bundle/Contents/MacOS/screensharingd -debug", 16),
      row(43, 1, "/x/a", 48), row(44, 1, "/x/b", 40), row(45, 1, "/x/c", 32),
    ];
    const out = await read({ rows: async () => ({ supported: true, rows: parts }), isFile: async () => false });
    expect(out.top!.cpu).toEqual([{ who: { mac: "screen-sharing" }, pct: 11 }, { who: { name: "a" }, pct: 6 }, { who: { name: "b" }, pct: 5 }]);
  });

  test("an app of the user's keeps its name, an unknown system program too; an empty command names nobody", async () => {
    const own = [row(50, 1, "/Applications/WindowServer.app/Contents/MacOS/WindowServer", 80), row(51, 1, "/usr/libexec/foo", 40), row(52, 1, "", 160)];
    const out = await read({ rows: async () => ({ supported: true, rows: own }), isFile: async () => false });
    expect(out.top!.cpu).toEqual([{ who: { name: "WindowServer" }, pct: 10 }, { who: { name: "foo" }, pct: 5 }]);
  });

  test("one listing is shared for 15 s", async () => {
    let listed = 0;
    let at = NOW;
    const now = createMachineNow({ system: async () => sys(GB, 1), rows: async () => { listed++; return { supported: true, rows: [] }; }, classify: async () => [], now: () => at });
    await Promise.all([now(null), now(null)]);
    at += PROCS_CACHE_MS - 1;
    await now(null);
    expect(listed).toBe(1);
    at += 1;
    await now(null);
    expect(listed).toBe(2);
  });

  test("a failed list or privacy mode names nobody and keeps the rest", async () => {
    const failed: (() => Promise<RowsResult>)[] = [async () => ({ supported: false, rows: [] }), async () => ({ supported: true, rows: [], error: "ps failed" }), async () => { throw new Error("boom"); }];
    for (const list of failed) {
      const out = await read({ rows: list });
      expect(out.top).toBeNull();
      expect(out.helpers.fit).toBe(4);
    }
    setPrivacy(true);
    try {
      let listed = 0;
      expect((await read({ rows: async () => { listed++; return { supported: true, rows }; } })).top).toBeNull();
      expect(listed).toBe(0);
    } finally {
      setPrivacy(false);
    }
  });
});

describe("GET /api/machine/now", () => {
  test("passes the chat on and answers 200", async () => {
    const asked: (string | null)[] = [];
    const module = makeMachineModule({ now: async (chat: string | null) => { asked.push(chat); return { top: null } as MachineNow; } } as unknown as MachineDeps);
    for (const query of ["?chat=abc", ""]) {
      expect((await module.read(new Database(":memory:"), new URL(`http://x/api/machine/now${query}`)))!.status).toBe(200);
    }
    expect(asked).toEqual(["abc", null]);
    expect((await machineModule.read(new Database(":memory:"), new URL("http://x/api/machine/now?chat=../x")))!.status).toBe(200);
  });
});

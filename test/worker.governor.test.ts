import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { byProcessor, capLimit, holdReason, governorResult, memoryBound, RUNNING_FRESH_MS, WORKERS_MAX, workerCap } from "../src/policy/worker.governor.ts";
import { HOLD_EPISODE_GAP_MS, readHeld } from "../src/policy/worker.held.ts";
import { availableMemory, memoryPressure, parseMeminfo, parsePressure, parseVmStat, resetMemoryCache } from "../src/storage/machine.memory.ts";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import { writeWorkersJson } from "../src/host/workers.unsafe.ts";
import { duration, matchesOwn, noteEdit, sizeOf, sizeWarnings } from "../src/host/workers.size.ts";
import { readMachine } from "../src/testing/test.governor.ts";
import { WatchBadges } from "../src/web/components/worker.watch.badge.tsx";
import { MID, T0, agentCall, reg } from "./workers.registry.fixture.ts";

const GB = 1024 ** 3;
// test-only fixtures
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                            500000.
Pages inactive:                           20000.
Pages speculative:                         3000.
Pages throttled:                              0.
Pages purgeable:                           1000.
`;
const MEMINFO = "MemTotal:       16000000 kB\nMemFree:          100000 kB\nMemAvailable:    8000000 kB\n";

describe("brief parse", () => {
  const brief = "Task: x. size S (≈45 min)\nOwn: new files, src/host/workers.registry.ts (minimal), src/web/*.tsx, test/\nDon't touch: test/test.preload.ts";
  test("size, an explicit ≈N min and the Own globs", () => {
    expect(sizeOf(brief)).toEqual({ size: "S", minutes: 45, own: ["src/host/workers.registry.ts", "src/web/*.tsx", "test/"] });
  });
  test("a size alone uses its named minutes; XS and M too", () => {
    expect(sizeOf("size XS")?.minutes).toBe(15);
    expect(sizeOf("size S")?.minutes).toBe(60);
    expect(sizeOf("size M (no more)")?.minutes).toBe(240);
  });
  test("minutes are read only next to the size label", () => {
    expect(sizeOf("takes ~3 min to read. size M (≈240 min)")?.minutes).toBe(240);
    expect(sizeOf("about ~3 min to read. size S ≈60 min")?.minutes).toBe(60);
    expect(sizeOf("about ~3 min to read. size M")?.minutes).toBe(240);
  });
  test("a bulleted Own list is read, and an edit to its second file gives no warning", () => {
    const prompt = "size S\nOwn:\n- src/one.ts\n* src/two.ts\n\nNotes: other.ts";
    expect(sizeOf(prompt)?.own).toEqual(["src/one.ts", "src/two.ts"]);
    const { r } = reg();
    r.onEvent(agentCall("t1", { description: "d", prompt, run_in_background: true }));
    r.onEvent({ type: "worker", parentToolUseId: "t1", kind: "assistant", toolUses: [{ id: "e1", name: "Edit", input: { file_path: "/repo/src/two.ts" } }] });
    expect(r.list()[0]!.warnings).toBeUndefined();
  });
  test("a missing size gives none, and a brief without Own has no globs", () => {
    expect(sizeOf("Run git status. Own: a.ts")).toBeNull();
    expect(sizeOf("size S")?.own).toEqual([]);
  });
});

describe("warnings", () => {
  const sized = { size: "S" as const, minutes: 60, own: ["src/a/*.ts", "b.ts"] };
  const min = (n: number) => n * 60_000;
  test("over size only past twice the minutes, with the plain text", () => {
    expect(sizeWarnings(sized, [], 0, min(120), true)).toEqual([]);
    expect(sizeWarnings(sized, [], 0, min(125), true)).toEqual(["Over its size: S (≈60 min), running 2 h 5 min"]);
    expect(sizeWarnings(sized, [], 0, min(125), false)).toEqual([]);
    expect(duration(45)).toBe("45 min");
    expect(duration(120)).toBe("2 h");
  });
  test("glob matching: file, folder, star and double star", () => {
    expect(matchesOwn("b.ts", "/repo/b.ts")).toBe(true);
    expect(matchesOwn("b.ts", "/repo/ab.ts")).toBe(false);
    expect(matchesOwn("src/a/*.ts", "/repo/src/a/x.ts")).toBe(true);
    expect(matchesOwn("src/a/*.ts", "/repo/src/a/deep/x.ts")).toBe(false);
    expect(matchesOwn("test/", "/repo/test/x.test.ts")).toBe(true);
    expect(matchesOwn("src/**/*.ts", "/repo/src/a/b/x.ts")).toBe(true);
  });
  test("outside-brief paths are collected and named with (+N)", () => {
    let out: string[] = [];
    for (const p of ["/repo/b.ts", "/repo/c.ts", "/repo/d.ts", "/repo/e.ts", "/repo/c.ts"]) out = noteEdit(sized, out, p);
    expect(out).toEqual(["/repo/c.ts", "/repo/d.ts", "/repo/e.ts"]);
    expect(sizeWarnings(sized, out, 0, 0, true)).toEqual(["Edited files outside its brief: /repo/c.ts, /repo/d.ts (+1)"]);
    expect(noteEdit({ ...sized, own: [] }, [], "/repo/z.ts")).toEqual([]);
  });
  test("the registry reads the brief and flags an Edit outside Own", () => {
    const { r } = reg();
    r.onEvent(agentCall("t1", { description: "d", prompt: "size S\nOwn: src/a.ts", run_in_background: true }));
    r.onEvent({ type: "worker", parentToolUseId: "t1", kind: "assistant", toolUses: [{ id: "e1", name: "Edit", input: { file_path: "/repo/src/a.ts" } }, { id: "e2", name: "Write", input: { file_path: "/repo/other.ts" } }] });
    expect(r.list()[0]!.warnings).toEqual(["Edited files outside its brief: /repo/other.ts"]);
  });
  test("a warning shows on the worker row badges", () => {
    const w = { taskId: "t", agentId: null, type: "x", description: "d", status: "running" as const, by: null, startedAt: "", lastTool: null, unsafe: false, transcriptPath: null, warnings: ["Over its size: S (≈60 min), running 2 h 5 min"] };
    expect(renderToStaticMarkup(createElement(WatchBadges, { w, live: true }))).toContain("Over its size: S (≈60 min), running 2 h 5 min");
  });
});

describe("governor", () => {
  test("cap is the least of 4, memory per 400 MB and load headroom, never below 1", () => {
    expect(workerCap({ availableBytes: 40 * GB, load1: 0, cores: 8 })).toBe(WORKERS_MAX);
    expect(workerCap({ availableBytes: 1.2 * GB, load1: 0, cores: 8 })).toBe(3);
    expect(workerCap({ availableBytes: 40 * GB, load1: 9.2, cores: 8 })).toBe(2);
    expect(workerCap({ availableBytes: 0.5 * GB, load1: 30, cores: 8 })).toBe(1);
  });
  test("this 8 GB iMac: 1.3-1.5 GB available, warning pressure, load 3, 8 cores runs 3 workers", () => {
    expect(workerCap({ availableBytes: 1.3 * GB, load1: 3, cores: 8, pressure: "warning" })).toBe(3);
    expect(workerCap({ availableBytes: 1.5 * GB, load1: 3, cores: 8, pressure: "warning" })).toBe(3);
  });
  test("critical pressure or under 300 MB available holds at one worker, warning does not", () => {
    expect(workerCap({ availableBytes: 40 * GB, load1: 0, cores: 8, pressure: "critical" })).toBe(1);
    expect(workerCap({ availableBytes: 0.29 * GB, load1: 0, cores: 8, pressure: "normal" })).toBe(1);
    expect(workerCap({ availableBytes: 0.5 * GB, load1: 0, cores: 8, pressure: "warning" })).toBe(1); // 1 by memory, not by pressure
    expect(workerCap({ availableBytes: 2 * GB, load1: 0, cores: 8, pressure: "warning" })).toBe(4);
    expect(workerCap({ availableBytes: 2 * GB, load1: 0, cores: 8, pressure: "unknown" })).toBe(4);
  });
  test("memory-bound means memory alone sets the cap", () => {
    expect(memoryBound({ availableBytes: 0.5 * GB, load1: 9.2, cores: 8 })).toBe(true);
    expect(memoryBound({ availableBytes: 40 * GB, load1: 0, cores: 8, pressure: "critical" })).toBe(true);
    expect(memoryBound({ availableBytes: 40 * GB, load1: 11, cores: 8 })).toBe(false);
    expect(memoryBound({ availableBytes: 1.1 * GB, load1: 9.2, cores: 8 })).toBe(false); // memory and load both allow 2
    expect(memoryBound({ availableBytes: 40 * GB, load1: 0, cores: 8 })).toBe(false); // the hard maximum
  });
  test("the hold reason shows the numbers and why", () => {
    expect(holdReason(2, { availableBytes: 1.2 * GB, load1: 9.2, cores: 8, pressure: "warning" })).toBe("Holding this worker: 2 running, the machine has 1229 MB available, memory pressure warning and load 9.2 on 8 cores (cap 2: load allows 2). Wait for one to finish.");
    expect(holdReason(1, { availableBytes: 2 * GB, load1: 0, cores: 8, pressure: "critical" })).toContain("(cap 1: memory is short (critical pressure))");
    expect(holdReason(1, { availableBytes: 0.2 * GB, load1: 0, cores: 8, pressure: "normal" })).toContain("memory is short (under 300 MB available)");
    expect(holdReason(2, { availableBytes: 0.8 * GB, load1: 0, cores: 8 })).toContain("memory allows 2 (400 MB each)");
  });

  describe("the hook", () => {
    let home: string;
    let prev: string | undefined;
    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), "cm-wg-"));
      prev = process.env.CLAUDE_MANAGER_HOME;
      process.env.CLAUDE_MANAGER_HOME = home;
    });
    afterEach(() => {
      if (prev === undefined) delete process.env.CLAUDE_MANAGER_HOME;
      else process.env.CLAUDE_MANAGER_HOME = prev;
      rmSync(home, { recursive: true, force: true });
    });
    const input = { tool_name: "Agent", session_id: MID };
    const tight = () => ({ availableBytes: 0.2 * GB, load1: 9.2, cores: 8, pressure: "critical" as const });
    const roomy = () => ({ availableBytes: 40 * GB, load1: 0, cores: 8 });
    const file = (times: number[]) => {
      const dir = join(home, "host", "workers");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${MID}.running.json`), JSON.stringify({ running: times.map((t, i) => ({ id: `w${i}`, t })) }));
    };
    const me = { ...input, tool_use_id: "me" };
    test("holds a launch at the cap, lets it through below it, and ignores stale and worker calls", () => {
      file([T0 - 1000]);
      expect(governorResult(me, {}, T0, tight)?.reason).toBe("Holding this worker: 1 running, the machine has 205 MB available, memory pressure critical and load 9.2 on 8 cores (cap 1: memory is short (critical pressure)). Wait for one to finish. The owner can free memory on the dashboard: Machine › Apps using memory.");
      expect(governorResult(me, {}, T0, roomy)).toBeNull();
      expect(governorResult({ ...me, agent_id: "a1" }, {}, T0, tight)).toBeNull();
      expect(governorResult({ ...me, tool_name: "Bash" }, {}, T0, tight)).toBeNull();
    });
    describe("the held marker", () => {
      const busy = () => ({ availableBytes: 40 * GB, load1: 11, cores: 8 }); // load-bound: plenty of memory
      test("is written on a hold only, with the memory limit named, and the episode keeps its start", () => {
        file([T0 - 1000]);
        expect(governorResult(me, {}, T0, roomy)).toBeNull();
        expect(readHeld(MID)).toBeNull();
        governorResult(me, {}, T0, tight);
        governorResult(me, {}, T0 + 5 * 60_000, tight);
        expect(readHeld(MID)).toEqual({ since: T0, last: T0 + 5 * 60_000, availableBytes: 0.2 * GB, memoryBound: true });
        const later = T0 + 5 * 60_000 + HOLD_EPISODE_GAP_MS + 1;
        file([later - 1000]); // the first worker's entry has gone stale by now
        governorResult(me, {}, later, tight);
        expect(readHeld(MID)?.since).toBe(later);
      });
      test("a load hold says so, and its hold text does not point to memory", () => {
        file([T0 - 1000]);
        const r = governorResult(me, {}, T0, busy, () => null);
        expect(readHeld(MID)?.memoryBound).toBe(false);
        expect(r?.reason).not.toContain("Apps using memory");
      });
      test("a marker that cannot be written leaves the decision as it was, with one stderr line", () => {
        file([T0 - 1000]);
        mkdirSync(join(home, "host", "workers", `${MID}.held.json`), { recursive: true }); // a folder where the file goes
        const lines: string[] = [];
        const write = process.stderr.write;
        process.stderr.write = ((s: string) => { lines.push(String(s)); return true; }) as typeof process.stderr.write;
        try {
          expect(governorResult(me, {}, T0, tight)?.rule).toBe("worker:governor");
        } finally {
          process.stderr.write = write;
        }
        expect(lines.filter((l) => l.includes("could not record the hold"))).toHaveLength(1);
      });
    });
    test("a stale entry does not count, a fresh one beside it does", () => {
      file([T0 - RUNNING_FRESH_MS - 1000]);
      expect(governorResult(me, {}, T0, tight)).toBeNull();
      file([T0 - RUNNING_FRESH_MS - 1000, T0 - 1000]);
      expect(governorResult(me, {}, T0, tight)?.reason).toContain("1 running");
    });
    test("the launch being checked is not counted: the first launch passes at cap 1, the second is held", () => {
      const r = new WorkerRegistry({ managerId: MID, now: () => T0, writeUnsafe: () => {}, writeRunning: writeWorkersJson });
      r.onEvent(agentCall("t1", { description: "d", prompt: "p", run_in_background: true }));
      expect(governorResult({ ...input, tool_use_id: "t1" }, {}, T0, tight)).toBeNull();
      r.onEvent(agentCall("t2", { description: "d", prompt: "p", run_in_background: true }));
      expect(governorResult({ ...input, tool_use_id: "t2" }, {}, T0, tight)?.reason).toContain("1 running");
    });
    test("without a tool_use_id one entry may be the call itself: held only above the cap", () => {
      file([T0 - 1000]);
      expect(governorResult(input, {}, T0, tight)).toBeNull();
      file([T0 - 1000, T0 - 2000]);
      expect(governorResult(input, {}, T0, tight)).not.toBeNull();
    });
    test("an unreadable running file allows the launch", () => {
      mkdirSync(join(home, "host", "workers", `${MID}.running.json`), { recursive: true });
      expect(governorResult(me, {}, T0, tight)).toBeNull();
    });
    describe("idle cores", () => {
      const load = (load1: number, over: { availableBytes?: number; pressure?: "critical" } = {}) => () => ({ availableBytes: 4 * GB, load1, cores: 8, ...over });
      let measured: number;
      beforeEach(() => { measured = 0; });
      const cpu = (pct: number | null) => () => (measured++, pct);
      const decide = (running: number, machine: ReturnType<typeof load>, read: () => number | null) => {
        file(Array.from({ length: running }, () => T0 - 1000));
        return governorResult(me, {}, T0, machine, read);
      };
      test("a half idle processor lets the launch through despite a long queue", () => {
        const m = { ...load(10)(), cpuPct: 53, running: 2 };
        expect([byProcessor(m), workerCap(m)]).toEqual([5, 4]);
        expect(decide(2, load(10), cpu(53))).toBeNull();
        expect(measured).toBe(1);
      });
      test("a busy processor holds, and the reason names its use", () => {
        expect(decide(3, load(10), cpu(97))?.reason).toBe("Holding this worker: 3 running, the machine has 4096 MB available, memory pressure unknown and load 10.0 on 8 cores, processor 97% busy (cap 3: the processor allows 3). Wait for one to finish.");
        expect(readHeld(MID)?.memoryBound).toBe(false);
      });
      test("a launch the load lets through is not measured", () => {
        expect(decide(1, load(10), cpu(97))).toBeNull();
        expect(measured).toBe(0);
      });
      test("no reading, or a failing one, is held exactly as without it", () => {
        const today = "Holding this worker: 2 running, the machine has 4096 MB available, memory pressure unknown and load 10.0 on 8 cores (cap 2: load allows 2). Wait for one to finish.";
        expect(decide(2, load(10), cpu(null))?.reason).toBe(today);
        const lines: string[] = [];
        const write = process.stderr.write;
        process.stderr.write = ((s: string) => { lines.push(String(s)); return true; }) as typeof process.stderr.write;
        try {
          expect(decide(2, load(10), () => { throw new Error("no cpus"); })?.reason).toBe(today);
        } finally {
          process.stderr.write = write;
        }
        expect(lines).toEqual(["claude-manager hook: worker governor went by the load alone, processor use not measured: no cpus\n"]);
      });
      test("short memory holds at one and measures nothing", () => {
        for (const over of [{ pressure: "critical" as const }, { availableBytes: 200 * 1024 ** 2 }]) {
          expect(decide(1, load(0, over), cpu(5))?.reason).toContain("(cap 1: memory is short");
        }
        expect(measured).toBe(0);
      });
      test("with idle cores, memory becomes the limit that holds", () => {
        const short = load(11, { availableBytes: 900 * 1024 ** 2 });
        expect(decide(2, short, cpu(20))?.reason).toContain("(cap 2: memory allows 2 (400 MB each)). Wait for one to finish. The owner can free memory");
        expect(readHeld(MID)?.memoryBound).toBe(true);
        expect(capLimit({ ...short(), cpuPct: 20, running: 2 })).toBe("memory");
      });
      test("without a load average (load 0, 100% busy) the queue decides", () => {
        const m = { ...load(0)(), cpuPct: 100, running: 4 };
        expect(byProcessor(m)).toBe(12);
        expect(workerCap(m)).toBe(WORKERS_MAX);
      });
    });
    test("nothing running means no machine read at all", () => {
      let reads = 0;
      expect(governorResult(me, {}, T0, () => (reads++, tight()))).toBeNull();
      expect(reads).toBe(0);
    });
  });

  test("the registry writes the last-seen time of running workers, and removes the file when none run", () => {
    const writes: unknown[] = [];
    const r = new WorkerRegistry({ managerId: MID, now: () => T0, writeUnsafe: () => {}, writeRunning: (_p, data) => void writes.push(data) });
    r.onEvent(agentCall("t1", { description: "d", prompt: "p", run_in_background: true }));
    expect(writes).toEqual([{ running: [{ id: "t1", t: T0 }] }]);
    expect(r.markAllStopped("test")).toBe(1);
    expect(writes.at(-1)).toBeNull();
  });
});

describe("machine memory", () => {
  beforeEach(resetMemoryCache);
  test("vm_stat: free + inactive + speculative + purgeable pages", () => {
    expect(parseVmStat(VM_STAT)).toBe((10000 + 20000 + 3000 + 1000) * 16384);
    expect(parseVmStat("garbage")).toBeNull();
  });
  test("meminfo: MemAvailable in kB", () => {
    expect(parseMeminfo(MEMINFO)).toBe(8_000_000 * 1024);
    expect(parseMeminfo("MemFree: 1 kB")).toBeNull();
  });
  test("availableMemory picks the platform reader and caches for 30 s", () => {
    let calls = 0;
    const deps = { platform: "darwin", vmStat: () => (calls++, VM_STAT), meminfo: () => "", cachePath: "" };
    expect(availableMemory({ ...deps, now: () => 1000 })).toBe(34000 * 16384);
    expect(availableMemory({ ...deps, now: () => 20_000 })).toBe(34000 * 16384);
    expect(calls).toBe(1);
    expect(availableMemory({ ...deps, now: () => 40_000 })).toBe(34000 * 16384);
    expect(calls).toBe(2);
    resetMemoryCache();
    expect(availableMemory({ ...deps, platform: "linux", meminfo: () => MEMINFO, now: () => 1000 })).toBe(8_000_000 * 1024);
  });
  test("a second process reads the disk cache instead of running vm_stat", () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-mem-"));
    try {
      const cachePath = join(dir, "m.json");
      const base = { platform: "darwin", meminfo: () => "", cachePath, now: () => 5000 };
      availableMemory({ ...base, vmStat: () => VM_STAT });
      resetMemoryCache();
      expect(availableMemory({ ...base, vmStat: () => { throw new Error("must not run"); } })).toBe(34000 * 16384);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("pressure is read with the bytes, cached with them, and spawns nothing on a hit", () => {
    let calls = 0;
    const deps = { platform: "darwin", vmStat: () => VM_STAT, pressure: () => (calls++, "2\n"), meminfo: () => "", cachePath: "" };
    expect(memoryPressure({ ...deps, now: () => 1000 })).toBe("warning");
    expect(availableMemory({ ...deps, now: () => 20_000 })).toBe(34000 * 16384);
    expect(memoryPressure({ ...deps, now: () => 20_000 })).toBe("warning");
    expect(calls).toBe(1);
    expect(parsePressure("4")).toBe("critical");
    expect(parsePressure("junk")).toBe("unknown");
    resetMemoryCache();
    expect(memoryPressure({ ...deps, platform: "linux", meminfo: () => MEMINFO, now: () => 1000 })).toBe("unknown");
    resetMemoryCache();
    expect(memoryPressure({ ...deps, pressure: () => { throw new Error("no sysctl"); }, now: () => 1000 })).toBe("unknown");
  });
  test("the test-run lock reads free memory through availableMemory", () => {
    availableMemory({ platform: "darwin", vmStat: () => VM_STAT, cachePath: "", now: () => Date.now() });
    expect(readMachine().freeMemory).toBeCloseTo((34000 * 16384) / totalmem(), 10);
  });
});

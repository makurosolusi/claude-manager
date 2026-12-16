import { describe, expect, test } from "bun:test";
import { captureWedgeSample, WEDGE_SAMPLE_TIMEOUT_MS, WEDGE_SAMPLES_KEPT, type SampleDeps } from "../src/host/host.sample.ts";
import { stopWedgedHost, type WedgeDeps } from "../src/host/host.ensure.ts";
import { ensureHostDir } from "../src/host/host.paths.ts";
import { useTempHome } from "./test.home.ts";

// The stack sample taken before autopilot stops a wedged host (macOS only; never blocks recovery).

useTempHome();
const DIR = "/test-only/host";

function fakes(over: Partial<SampleDeps> = {}) {
  const logs: string[] = [];
  const argvs: { argv: string[]; timeoutMs: number }[] = [];
  const removed: string[] = [];
  const d: Partial<SampleDeps> = {
    platform: "darwin",
    dir: DIR,
    now: () => new Date("2026-12-16T01:09:00.000Z"),
    log: (l) => void logs.push(l),
    run: async (argv, timeoutMs) => (argvs.push({ argv, timeoutMs }), 0),
    list: () => [],
    remove: (p) => void removed.push(p),
    ...over,
  };
  return { d, logs, argvs, removed };
}

describe("captureWedgeSample", () => {
  test("runs /usr/bin/sample with the hard timeout, saves into the host dir and logs the file", async () => {
    const { d, logs, argvs } = fakes();
    const file = await captureWedgeSample(4242, d);
    expect(file).toBe(`${DIR}/host-wedge-2026-12-16T01-09-00.000Z.txt`);
    expect(argvs).toEqual([{ argv: ["/usr/bin/sample", "4242", "3", "-file", file!], timeoutMs: WEDGE_SAMPLE_TIMEOUT_MS }]);
    expect(logs).toEqual([`wedged host 4242: stack sample saved to ${file}`]);
  });

  test("logs the host's last resolved path ahead of the sample line", async () => {
    const { d, logs } = fakes({ crumb: () => "2026-12-16T01:08:59.000Z /Users/x/stuck.fifo" });
    await captureWedgeSample(4242, d);
    expect(logs).toHaveLength(2);
    expect(logs[0]).toBe("wedged host 4242: last path it resolved (it may be stuck opening it): 2026-12-16T01:08:59.000Z /Users/x/stuck.fifo");
    expect(logs[1]).toContain("stack sample saved");
  });

  test("other platforms run nothing", async () => {
    const { d, logs, argvs } = fakes({ platform: "linux" });
    expect(await captureWedgeSample(4242, d)).toBeNull();
    expect({ argvs, logs }).toEqual({ argvs: [], logs: [] });
  });

  test("only the 5 newest wedge files stay; other files are never removed", async () => {
    const names = Array.from({ length: 7 }, (_, i) => `host-wedge-2026-12-1${i}T00-00-00.000Z.txt`);
    const { d, removed } = fakes({ list: () => [...names].reverse().concat("host.log", "state.json") });
    await captureWedgeSample(4242, d);
    expect(WEDGE_SAMPLES_KEPT).toBe(5);
    expect(removed).toEqual([`${DIR}/${names[0]}`, `${DIR}/${names[1]}`]);
  });

  test("a timeout, a non-zero exit and a spawn error are logged and return null", async () => {
    for (const [run, text] of [
      [async () => "timeout" as const, "timed out after 10 s"],
      [async () => 1, "failed (exit 1)"],
      [async () => { throw new Error("ENOENT"); }, "not taken (ENOENT)"],
    ] as const) {
      const { d, logs, removed } = fakes({ run });
      expect(await captureWedgeSample(4242, d)).toBeNull();
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain(text);
      expect(logs[0]).toContain("stopping it anyway");
      expect(removed).toEqual([]);
    }
  });
});

describe("stopWedgedHost with a sample", () => {
  const HOST = 5000; // test-only pid

  test("samples before any signal, then stops the host", async () => {
    ensureHostDir();
    const events: string[] = [];
    let up = true;
    const d: WedgeDeps = {
      ps: () => null,
      kill: (pid, sig) => (events.push(`kill ${pid} ${sig}`), void (up = false)),
      alive: () => up,
      sample: async (pid) => void events.push(`sample ${pid}`),
    };
    await stopWedgedHost(HOST, d);
    expect(events).toEqual([`sample ${HOST}`, `kill ${HOST} SIGTERM`]);
  });
});

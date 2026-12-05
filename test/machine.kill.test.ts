import { describe, expect, test } from "bun:test";
import { KILL_GRACE_MS, killTargets, type KillOpts } from "../src/machine/process.kill.ts";
import type { ProcClass, ProcRow } from "../src/server/machine.types.ts";
import { isWin, posixOnly } from "./test.platform.ts";

// Every signal here goes to a fake, except the two tests that spawn their own child and signal only that pid.
const STARTED = "2026-11-29T10:00:00.000Z";
const row = (pid: number, cls: ProcClass, startedAt = STARTED): ProcRow => ({
  pid, ppid: 1, cls, label: cls, rssMb: 1, cpu: 0, ageSec: 1, startedAt, managerId: null, tty: false,
  killable: ["host-stray", "dashboard-leftover", "mcp-orphan", "manager-leftover", "claude-detached", "chrome-headless", "bun-orphan"].includes(cls), why: "test",
});

/** A fake world: `scans` answers the first and second scan; signals are recorded, never sent. */
function fake(scans: ProcRow[][], fail?: (pid: number, sig: string) => Error | null) {
  const signals: string[] = [];
  const logs: string[] = [];
  const sleeps: number[] = [];
  let n = 0;
  const opts: KillOpts = {
    scan: async () => scans[Math.min(n++, scans.length - 1)]!,
    signal: (pid, sig) => {
      const err = fail?.(pid, sig);
      if (err) throw err;
      signals.push(`${sig}:${pid}`);
    },
    sleep: async (ms) => void sleeps.push(ms),
    log: (l) => void logs.push(l),
  };
  return { opts, signals, logs, sleeps, scans: () => n };
}
const esrch = () => Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });

describe("killTargets", () => {
  test("a non-killable class is refused and never signalled", async () => {
    const f = fake([[row(500, "interactive"), row(301, "manager"), row(950, "zombie"), row(300, "host")]]);
    const out = await killTargets([500, 301, 950, 300].map((pid) => ({ pid, startedAt: STARTED })), f.opts);
    expect(out.map((r) => r.outcome)).toEqual(["refused", "refused", "refused", "refused"]);
    expect(out[0]!.message).toContain("interactive");
    expect(f.signals).toEqual([]);
  });
  test("a startedAt mismatch (pid reused) is refused; within 3 s is accepted", async () => {
    const f = fake([[row(700, "claude-detached")], []]);
    const reused = await killTargets([{ pid: 700, startedAt: "2026-11-29T09:00:00.000Z" }], f.opts);
    expect(reused[0]).toMatchObject({ outcome: "refused" });
    expect(reused[0]!.message).toContain("reload the list");
    expect(f.signals).toEqual([]);
    const g = fake([[row(700, "claude-detached")], []]);
    const near = await killTargets([{ pid: 700, startedAt: "2026-11-29T10:00:02.500Z" }], g.opts);
    expect(near[0]!.outcome).toBe("stopped");
    expect(g.signals).toEqual(["SIGTERM:700"]);
  });
  test("an unreadable startedAt is refused", async () => {
    const f = fake([[row(700, "claude-detached")]]);
    expect((await killTargets([{ pid: 700, startedAt: "yesterday" }], f.opts))[0]!.outcome).toBe("refused");
    expect(f.signals).toEqual([]);
  });
  test("SIGTERM, then SIGKILL only while the same fingerprint holds", async () => {
    const f = fake([
      [row(700, "claude-detached"), row(800, "chrome-headless"), row(900, "bun-orphan")],
      // 700 still the same process; 800 exited; 900's pid was reused by another process.
      [row(700, "claude-detached"), row(900, "interactive", "2026-11-29T11:59:00.000Z")],
    ]);
    const out = await killTargets([700, 800, 900].map((pid) => ({ pid, startedAt: STARTED })), f.opts);
    expect(out.map((r) => `${r.pid}:${r.outcome}`)).toEqual(["700:killed", "800:stopped", "900:stopped"]);
    expect(f.signals).toEqual(["SIGTERM:700", "SIGTERM:800", "SIGTERM:900", "SIGKILL:700"]);
    expect(f.sleeps).toEqual([KILL_GRACE_MS]);
  });
  test("a process that turned zombie after SIGTERM gets no SIGKILL", async () => {
    const f = fake([[row(700, "claude-detached")], [row(700, "zombie")]]);
    expect((await killTargets([{ pid: 700, startedAt: STARTED }], f.opts))[0]!.outcome).toBe("stopped");
    expect(f.signals).toEqual(["SIGTERM:700"]);
  });
  test("a gone pid gives gone, also when it exits between scan and signal", async () => {
    const f = fake([[row(800, "chrome-headless")]], (pid) => (pid === 800 ? esrch() : null));
    const out = await killTargets([{ pid: 123, startedAt: STARTED }, { pid: 800, startedAt: STARTED }], f.opts);
    expect(out.map((r) => r.outcome)).toEqual(["gone", "gone"]);
    expect(f.sleeps).toEqual([]);
  });
  test("pids 0, 1, negative and our own are refused before any lookup", async () => {
    const f = fake([[row(1, "claude-detached"), row(process.pid, "bun-orphan")]]);
    const out = await killTargets([0, 1, -5, process.pid].map((pid) => ({ pid, startedAt: STARTED })), f.opts);
    expect(out.every((r) => r.outcome === "refused")).toBe(true);
    expect(f.signals).toEqual([]);
  });
  test("a failed re-scan refuses everything; a failed check scan sends no SIGKILL", async () => {
    const down: KillOpts = { ...fake([]).opts, scan: async () => { throw new Error("ps failed"); } };
    expect((await killTargets([{ pid: 700, startedAt: STARTED }], down))[0]).toMatchObject({ outcome: "refused" });
    let n = 0;
    const f = fake([[row(700, "claude-detached")]]);
    const half: KillOpts = { ...f.opts, scan: async () => { if (n++) throw new Error("ps failed"); return [row(700, "claude-detached")]; } };
    expect((await killTargets([{ pid: 700, startedAt: STARTED }], half))[0]!.outcome).toBe("stopped");
    expect(f.signals).toEqual(["SIGTERM:700"]);
  });
  test("duplicates are signalled once and the log has only pid and class", async () => {
    const f = fake([[row(700, "claude-detached")], []]);
    const out = await killTargets([{ pid: 700, startedAt: STARTED }, { pid: 700, startedAt: STARTED }], f.opts);
    expect(out).toHaveLength(1);
    expect(f.signals).toEqual(["SIGTERM:700"]);
    expect(f.logs).toEqual(["machine: stopped pid 700 (claude-detached)"]);
  });
});

describe("killTargets with a real child (the only processes these tests signal)", () => {
  const spawnChild = async (script: string) => {
    const child = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "ignore" });
    const reader = child.stdout.getReader();
    await reader.read(); // the child prints once its handlers are set up
    reader.releaseLock();
    const startedAt = new Date().toISOString();
    const alive = () => child.exitCode === null && child.signalCode === null;
    const scan = async () => (alive() ? [row(child.pid, "bun-orphan", startedAt)] : []);
    return { child, startedAt, scan };
  };
  test("SIGTERM stops it through the real signal path", async () => {
    const { child, startedAt, scan } = await spawnChild("console.log('ready'); setTimeout(() => {}, 60000)");
    const out = await killTargets([{ pid: child.pid, startedAt }], { scan, sleep: async () => void (await child.exited), log: () => {} });
    expect(out[0]!.outcome).toBe("stopped");
    expect(child.signalCode).toBe(isWin ? null : "SIGTERM"); // Windows has no signals: the child is terminated
  });
  posixOnly("a child cannot ignore a Windows terminate").test("a child that ignores SIGTERM is killed with SIGKILL", async () => {
    const { child, startedAt, scan } = await spawnChild("process.on('SIGTERM', () => {}); console.log('ready'); setTimeout(() => {}, 60000)");
    const out = await killTargets([{ pid: child.pid, startedAt }], { scan, sleep: () => Bun.sleep(200), log: () => {} });
    expect(out[0]!.outcome).toBe("killed");
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
  });
});

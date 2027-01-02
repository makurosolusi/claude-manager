import { describe, expect, test } from "bun:test";
import { cpuShareSync, makeCpuShare, type Ticks } from "../src/machine/cpu.share.ts";

function share(ticks: Ticks[]) {
  const waits: number[] = [];
  const clock = { at: 1_000_000 };
  let i = 0;
  const read = () => ticks[Math.min(i++, ticks.length - 1)]!;
  const cpu = makeCpuShare({ read, now: () => clock.at, wait: async (ms) => { waits.push(ms); } });
  return { cpu, waits, clock };
}
const t = (busy: number, total: number): Ticks => ({ busy, total });

describe("processor share", () => {
  test("the first read waits once and gives a number; within 1 s the same one", async () => {
    const { cpu, waits, clock } = share([t(0, 0), t(25, 100), t(100, 200)]);
    expect(await cpu()).toBe(25);
    clock.at += 500;
    expect(await cpu()).toBe(25);
    expect(waits).toEqual([300]);
  });

  test("a reading older than 90 s is not averaged over: it measures anew", async () => {
    const { cpu, waits, clock } = share([t(0, 0), t(10, 100), t(10, 100_000), t(60, 100_100)]);
    await cpu();
    clock.at += 91_000;
    expect(await cpu()).toBe(50);
    expect(waits).toEqual([300, 300]);
  });

  test("two callers at once share one measure", async () => {
    const { cpu, waits } = share([t(0, 0), t(40, 100)]);
    expect(await Promise.all([cpu(), cpu()])).toEqual([40, 40]);
    expect(waits).toEqual([300]);
  });

  test("the blocking read waits 300 ms between two readings, by the same rule", () => {
    const waits: number[] = [];
    const of = (ticks: Ticks[]) => cpuShareSync({ read: () => ticks.shift()!, wait: (ms) => void waits.push(ms) });
    expect(of([t(0, 0), t(97, 100)])).toBe(97);
    expect(of([t(5, 100), t(5, 100)])).toBeNull();
    expect(waits).toEqual([300, 300]);
  });

  test("ticks that did not move or went back give null", async () => {
    expect(await share([t(5, 100), t(5, 100)]).cpu()).toBeNull();
    expect(await share([t(50, 100), t(10, 20)]).cpu()).toBeNull();
    expect(await share([t(50, 100), t(40, 200)]).cpu()).toBeNull();
  });
});

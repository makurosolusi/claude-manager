import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type QaChrome, type QaChromeDeps, reapQaChrome, stopQaChrome } from "../scripts/qa.chrome.ts";

const NOW = 10_000_000; // test-only
const HOUR = 3_600_000;

function setup(entries: QaChrome[], commands: Record<number, string>) {
  const pidsFile = join(mkdtempSync(join(tmpdir(), "qa-chrome-")), "chrome.pids.json");
  writeFileSync(pidsFile, JSON.stringify(entries));
  const killed: number[] = [];
  const deps: QaChromeDeps = { commandOf: async (pid) => commands[pid], kill: (pid) => void killed.push(pid), now: () => NOW, pidsFile };
  const saved = () => JSON.parse(readFileSync(pidsFile, "utf8")) as QaChrome[];
  return { deps, killed, saved };
}
const entry = (pid: number, ageMs: number): QaChrome => ({ pid, port: 9222, profile: `/p/${pid}`, startedAt: NOW - ageMs });
const cmd = (pid: number) => `chrome --headless=new --user-data-dir=/p/${pid}`;

describe("reapQaChrome", () => {
  test("kills only stale entries whose command line matches; prunes stale ones, keeps fresh", async () => {
    const entries = [entry(1, 2 * HOUR), entry(2, 2 * HOUR), entry(3, 2 * HOUR), entry(4, 60_000)];
    // 1 stale+matching, 2 stale but pid reused by another program, 3 stale and already dead, 4 fresh.
    const { deps, killed, saved } = setup(entries, { 1: cmd(1), 2: "vim notes.txt", 4: cmd(4) });
    expect(await reapQaChrome(HOUR, deps)).toEqual([1]);
    expect(killed).toEqual([1]);
    expect(saved().map((e) => e.pid)).toEqual([4]);
  });
  test("uses a one hour default and a missing file is fine", async () => {
    const { deps, killed } = setup([entry(1, HOUR - 1)], { 1: cmd(1) });
    expect(await reapQaChrome(undefined, deps)).toEqual([]);
    expect(killed).toEqual([]);
  });
});

describe("stopQaChrome", () => {
  test("kills a matching entry and drops it", async () => {
    const { deps, killed, saved } = setup([entry(1, 0), entry(2, 0)], { 1: cmd(1), 2: cmd(2) });
    expect(await stopQaChrome(1, deps)).toBe(true);
    expect(killed).toEqual([1]);
    expect(saved().map((e) => e.pid)).toEqual([2]);
  });
  test("does not kill an unrecorded pid or a recycled one", async () => {
    const { deps, killed } = setup([entry(1, 0)], { 1: "other", 9: cmd(9) });
    expect(await stopQaChrome(9, deps)).toBe(false);
    expect(await stopQaChrome(1, deps)).toBe(false);
    expect(killed).toEqual([]);
  });
});

import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { RUNNING_FRESH_MS, runningFilePath } from "../src/policy/worker.governor.ts";
import { mostRunning } from "../src/policy/worker.running.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = 1_800_000_000_000;
const running = (chat: string, n: number, t = NOW) => {
  mkdirSync(dirname(runningFilePath(chat)), { recursive: true });
  writeFileSync(runningFilePath(chat), JSON.stringify({ running: Array.from({ length: n }, (_, i) => ({ id: `w${i}`, t })) }));
};

describe("mostRunning", () => {
  test("no folder is 0", () => expect(mostRunning(NOW)).toBe(0));

  test("the manager with the most fresh helpers counts, not the sum", () => {
    running("one", 1);
    running("three", 3);
    expect(mostRunning(NOW)).toBe(3);
  });

  test("stale entries do not count", () => {
    running("old", 3, NOW - RUNNING_FRESH_MS - 1);
    expect(mostRunning(NOW)).toBe(0);
  });

  test("an unreadable file is 0 for that manager, with a warning", () => {
    mkdirSync(runningFilePath("broken"), { recursive: true });
    running("two", 2);
    const lines: string[] = [];
    const warn = console.warn;
    console.warn = (line: string) => void lines.push(line);
    try {
      expect(mostRunning(NOW)).toBe(2);
    } finally {
      console.warn = warn;
    }
    expect(lines).toEqual(["machine: helpers of broken not counted: EISDIR"]);
  });
});

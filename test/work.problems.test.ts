import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { readWork, workLogPath } from "../src/work/work.log.ts";
import { installProblemLog, noteProblem, PROBLEM_GAP_MS, PROBLEM_TEXTS_PER_HOUR, type ProblemLogOptions } from "../src/work/work.problems.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

let undo = () => {};
afterEach(() => undo());

function install(opts: ProblemLogOptions = {}) {
  const printed: unknown[][] = [];
  const target = { error: (...a: unknown[]) => void printed.push(a), warn: (...a: unknown[]) => void printed.push(a) };
  const original = target.error;
  undo = installProblemLog("dashboard", { console: target, ...opts });
  return { target, printed, original };
}
const items = () => readWork().flatMap((i) => (i.kind === "problem" ? [i] : []));

describe("work problems", () => {
  test("prints as before and keeps one redacted, short, stackless line", () => {
    const { target, printed } = install();
    const secret = `sk-ant-api03-${"a1B2".repeat(10)}`;
    const err = new Error(`cannot read ${homedir()}/x with ${secret}\n    at secretStack (file.ts:1:1)`);
    target.warn("dashboard: sync:", err);
    expect(printed).toEqual([["dashboard: sync:", err]]);
    expect(items()).toEqual([expect.objectContaining({ where: "dashboard", times: 1, text: "dashboard: sync: cannot read ~/x with ***" })]);
    target.error(`long ${"word ".repeat(100)}`);
    expect(items().find((i) => i.text.startsWith("long"))!.text).toHaveLength(200);
  });

  test("drops the detail of people chat and peer lines", () => {
    const { target } = install();
    target.error("people chat: POST /send: see you at noon");
    expect(items()[0]!.text).toBe("people chat: POST /send");
  });

  test("counts repeats that differ only in numbers and ids, writing at most once a gap", () => {
    let t = Date.now();
    const { target } = install({ now: () => t });
    for (let i = 0; i < 50; i++) target.error(`chat: pid ${1000 + i}: closing failed`);
    expect(items()).toEqual([expect.objectContaining({ times: 1 })]);
    t += PROBLEM_GAP_MS;
    target.error("chat: pid 7: closing failed");
    expect(items()).toEqual([expect.objectContaining({ times: 51, text: "chat: pid 1000: closing failed" })]);
  });

  test("writes the last count later, and on undo", async () => {
    const { target } = install({ gapMs: 20 });
    target.error("boom");
    target.error("boom");
    await Bun.sleep(60);
    expect(items()[0]!.times).toBe(2);
    target.error("boom");
    target.error("boom");
    undo();
    expect(items()[0]!.times).toBe(4);
  });

  test("keeps only so many different texts per hour", () => {
    let t = Date.now();
    const { target } = install({ now: () => t });
    const name = (i: number) => `fail ${"x".repeat(i + 1)}`;
    for (let i = 0; i <= PROBLEM_TEXTS_PER_HOUR; i++) target.error(name(i));
    expect(items()).toHaveLength(PROBLEM_TEXTS_PER_HOUR);
    t += 60 * 60_000;
    target.error(name(PROBLEM_TEXTS_PER_HOUR));
    expect(items()).toHaveLength(PROBLEM_TEXTS_PER_HOUR + 1);
  });

  test("a failing log write neither throws nor recurses", () => {
    mkdirSync(workLogPath(), { recursive: true }); // a directory where the file should be
    const { target, printed } = install();
    expect(() => target.error("first")).not.toThrow();
    target.error("second");
    expect(printed.map((a) => String(a[0]).slice(0, 14))).toEqual(["first", "work problems:", "second"]);
  });

  test("undo restores the console; nothing is noted without an install, nor on the real console under test", () => {
    const { target, original } = install();
    undo();
    expect(target.error).toBe(original);
    const real = console.error;
    undo = installProblemLog("host");
    expect(console.error).toBe(real);
    noteProblem("error: nobody listens");
    expect(items()).toEqual([]);
  });
});

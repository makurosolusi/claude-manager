import { describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { CliError } from "../src/cli.error.ts";
import { RECORD_DEFAULT_SECONDS, RECORD_FREE_SECONDS, RECORD_MAX_SECONDS, recordSeconds } from "../src/browser/browser.record.ts";
import { readDecisions } from "../src/policy/decisions.log.ts";
import { recordRoute } from "../src/server/browser.record.api.ts";
import { useCommandRig } from "./browser/command.rig";
import { caller } from "./browser/session.deps";

// `browser record` and the dashboard's Record route, against the fake agent-browser (its `record stop` is the frame source).

const t = useCommandRig();
const ORDER = "the owner said: record the whole checkout for a minute"; // test-only
const SESSION = "b-abcdef12-1";

/** A clock the fake wait moves, so the printed length is what was waited, not how long the test took. */
function clock() {
  const waits: number[] = [];
  let at = Date.now(); // from the real time: the session was opened at it, and the idle sweep reads this clock
  return { waits, now: () => at, sleep: async (ms: number) => void (waits.push(ms), (at += ms)) };
}
const record = (args: string[], c = clock()) => t.run(["record", ...args], { deps: { ...t.rig.deps, now: c.now }, sleep: c.sleep }).then((code) => ({ code, c }));

describe("recordSeconds", () => {
  test(`defaults to ${RECORD_DEFAULT_SECONDS} s and allows up to ${RECORD_FREE_SECONDS} s with no order`, () => {
    expect(recordSeconds(undefined)).toBe(10);
    expect(recordSeconds(1)).toBe(1);
    expect(recordSeconds(RECORD_FREE_SECONDS)).toBe(30);
  });
  test("over 30 s needs a quoted order of real length; a blank or short one is refused", () => {
    for (const quote of [undefined, "", "  ", "ok"]) expect(() => recordSeconds(31, quote)).toThrow(/explicit order/);
    expect(recordSeconds(31, ORDER)).toBe(31);
    expect(recordSeconds(RECORD_MAX_SECONDS, ORDER)).toBe(120);
  });
  test(`never over ${RECORD_MAX_SECONDS} s, even with an order; zero, fractions and negatives are refused`, () => {
    expect(() => recordSeconds(121, ORDER)).toThrow(/120 s maximum/);
    for (const bad of [0, -3, 1.5, Number.NaN]) expect(() => recordSeconds(bad)).toThrow(CliError);
  });
});

describe("browser record", () => {
  test("records 10 s by default, saves a .webm in the shots folder and prints its path, size and length", async () => {
    await t.run(["open", t.page()]);
    t.said.length = 0;
    const { code, c } = await record([]);
    expect(code).toBe(0);
    expect(c.waits).toEqual([10_000]);
    const [path, line] = t.said[0]!.split("\n");
    expect(path).toMatch(/browser\/shots\/b-abcdef12-1-.*\.webm$/);
    expect(existsSync(path!)).toBe(true);
    expect(statSync(path!).size).toBe(2052);
    expect(line).toContain("2 KB, 10 s");
  });

  test("--seconds sets the length up to 30 s without an order", async () => {
    await t.run(["open", t.page()]);
    const { code, c } = await record(["--seconds", "30"]);
    expect([code, c.waits]).toEqual([0, [30_000]]);
    expect(t.said.at(-1)).toContain("30 s");
  });

  test("31 s without --owner-ordered is refused before anything is recorded", async () => {
    await t.run(["open", t.page()]);
    await expect(record(["--seconds", "31"])).rejects.toThrow(/--owner-ordered/);
    await expect(record(["--seconds", "abc"])).rejects.toThrow(/whole number/);
    expect(t.said.some((l) => l.includes(".webm"))).toBe(false);
  });

  test("over 120 s is refused even with an order", async () => {
    await t.run(["open", t.page()]);
    await expect(record(["--seconds", "121", "--owner-ordered", ORDER])).rejects.toThrow(/maximum/);
  });

  test("with --owner-ordered a 60 s clip is recorded, and the quote is on the decision log and the audit", async () => {
    await t.run(["open", t.page()]);
    const { code, c } = await record(["--seconds", "60", "--owner-ordered", ORDER]);
    expect([code, c.waits]).toEqual([0, [60_000]]);
    expect(readDecisions().items.some((d) => d.reason === ORDER && d.summary?.includes(SESSION))).toBe(true);
  });

  test("a session that is not the caller's is refused", async () => {
    await t.run(["open", t.page()]);
    await expect(t.run(["record", "--session", SESSION], { caller: caller("someoneelse1") })).rejects.toThrow(/belongs to another session/);
  });
});

describe("the dashboard's Record route", () => {
  const dash = { agent: false, id: null, by: "dashboard" } as const;

  test("saves a clip for a session and answers with its path, size and summary; the owner's click allows 60 s", async () => {
    await t.run(["open", t.page()]);
    const c = clock();
    const res = await recordRoute(SESSION, { seconds: 60 }, dash, t.rig.deps, c.sleep);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { path: string; bytes: number; summary: string };
    expect([c.waits, body.bytes, existsSync(body.path), body.path.endsWith(".webm")]).toEqual([[60_000], 2052, true, true]);
    expect(body.summary).toContain("2 KB");
  });

  test("a bad length is 400, over 120 s too, an unknown session 404", async () => {
    await t.run(["open", t.page()]);
    const c = clock();
    for (const seconds of ["ten", 0, 121]) expect((await recordRoute(SESSION, { seconds }, dash, t.rig.deps, c.sleep)).status).toBe(400);
    expect((await recordRoute("b-nobody1-9", {}, dash, t.rig.deps, c.sleep)).status).toBe(404);
    expect(c.waits).toEqual([]);
  });
});

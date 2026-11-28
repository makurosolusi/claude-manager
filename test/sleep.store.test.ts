import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  REPORT_MESSAGE_MAX,
  REPORT_READ_MAX,
  REPORT_SESSION_MAX,
  SLEEP_KEEP,
  appendReport,
  listReports,
  listSleeps,
  pruneSleeps,
  readReport,
  readState,
  sinceStamp,
  sleepDir,
  writeState,
} from "../src/policy/sleep.store.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const SINCE = "2026-11-28T23:10:00.000Z";
const mode = (p: string) => statSync(p).mode & 0o777;

describe("sleep.store", () => {
  test("stamp is filesystem safe and sleepDir is 0700", () => {
    expect(sinceStamp(SINCE)).toBe("2026-11-28T23-10-00Z");
    const dir = sleepDir(SINCE);
    expect(dir).toBe(join(ctx.app, "sleep", "2026-11-28T23-10-00Z"));
    expect(mode(dir)).toBe(0o700);
    expect(() => sleepDir("../../etc")).toThrow("invalid sleep since time");
  });

  test("append writes a header and 0600 file", () => {
    expect(appendReport(SINCE, "sess-1", "hello")).toBe("written");
    const path = join(sleepDir(SINCE), "sess-1.md");
    expect(mode(path)).toBe(0o600);
    expect(readFileSync(path, "utf8")).toMatch(/\n## \d{4}-\d\d-\d\dT[\d:.]+Z\n\nhello\n$/);
  });

  test("message cap truncates and marks", () => {
    expect(appendReport(SINCE, "s", "x".repeat(REPORT_MESSAGE_MAX + 100))).toBe("truncated");
    const text = readReport(SINCE, "s");
    expect(text).toContain("[message truncated]");
    expect(text.split("x").length - 1).toBe(REPORT_MESSAGE_MAX);
  });

  test("session cap stops appending and records it once", () => {
    const msg = "y".repeat(REPORT_MESSAGE_MAX - 100);
    const results = Array.from({ length: 20 }, () => appendReport(SINCE, "big", msg));
    expect(results.filter((r) => r === "capped").length).toBeGreaterThan(1);
    const path = join(sleepDir(SINCE), "big.md");
    const size = statSync(path).size;
    expect(size).toBeGreaterThanOrEqual(REPORT_SESSION_MAX);
    expect(size).toBeLessThan(REPORT_SESSION_MAX + 200);
    expect(readFileSync(path, "utf8").split("session report cap reached").length - 1).toBe(1);
    expect(appendReport(SINCE, "big", "more")).toBe("capped");
    expect(statSync(path).size).toBe(size);
  });

  test("bad session ids are rejected and nothing is written", () => {
    for (const bad of ["", "../x", "a/b", "a.b", "a b", "x".repeat(129)]) {
      expect(() => appendReport(SINCE, bad, "m")).toThrow("invalid session id");
    }
    expect(() => writeState(SINCE, "../x", { count: 1, lastHash: null })).toThrow("invalid session id");
    expect(existsSync(join(ctx.app, "sleep"))).toBe(false);
  });

  test("state round trip is atomic and 0600", () => {
    expect(readState(SINCE, "s1")).toEqual({ count: 0, lastHash: null });
    writeState(SINCE, "s1", { count: 3, lastHash: "abc" });
    expect(readState(SINCE, "s1")).toEqual({ count: 3, lastHash: "abc" });
    const dir = sleepDir(SINCE);
    expect(mode(join(dir, "s1.state.json"))).toBe(0o600);
    expect(readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    writeFileSync(join(dir, "s2.state.json"), "{nope");
    expect(() => readState(SINCE, "s2")).toThrow("invalid state JSON");
  });

  test("list and read caps", () => {
    expect(listReports(SINCE)).toEqual([]);
    appendReport(SINCE, "b", "bb");
    appendReport(SINCE, "a", "aa");
    writeState(SINCE, "a", { count: 1, lastHash: null });
    const list = listReports(SINCE);
    expect(list.map((r) => r.sessionId).sort()).toEqual(["a", "b"]);
    expect(list[0]!.bytes).toBe(statSync(join(sleepDir(SINCE), "a.md")).size);
    expect(readReport(SINCE, "a", 5)).toHaveLength(5);
    for (let i = 0; i < 6; i++) appendReport(SINCE, "long", "z".repeat(REPORT_MESSAGE_MAX));
    expect(Buffer.byteLength(readReport(SINCE, "long", 10 * REPORT_READ_MAX))).toBe(REPORT_READ_MAX);
  });

  test("listReports is newest first by mtime, then by id", () => {
    for (const id of ["old", "b", "a", "new"]) appendReport(SINCE, id, id);
    const at = (id: string, sec: number) => utimesSync(join(sleepDir(SINCE), `${id}.md`), sec, sec);
    at("old", 1_000);
    at("a", 2_000);
    at("b", 2_000);
    at("new", 3_000);
    expect(listReports(SINCE).map((r) => r.sessionId)).toEqual(["new", "a", "b", "old"]);
  });

  test("reading a missing session or sleep returns empty", () => {
    expect(readReport(SINCE, "nope", 100)).toBe("");
    expect(listReports("2020-01-01T00:00:00Z")).toEqual([]);
    expect(listSleeps()).toEqual([]);
  });

  test("prune keeps exactly 5 newest and never escapes the root", () => {
    expect(SLEEP_KEEP).toBe(5);
    for (let d = 1; d <= 8; d++) sleepDir(`2026-11-0${d}T01:00:00Z`);
    const outside = join(ctx.home, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "x");
    symlinkSync(outside, join(ctx.app, "sleep", "link"));
    mkdirSync(join(ctx.app, "sleep", "odd..name"));
    expect(() => sleepDir("2026-11-01T01:00:00Z/../..")).toThrow();
    expect(pruneSleeps()).toEqual(["2026-11-03T01-00-00Z", "2026-11-02T01-00-00Z", "2026-11-01T01-00-00Z"]);
    expect(listSleeps()).toHaveLength(5);
    expect(listSleeps()[0]).toBe("2026-11-08T01-00-00Z");
    expect(existsSync(join(outside, "keep.txt"))).toBe(true);
    expect(existsSync(join(ctx.app, "sleep", "odd..name"))).toBe(true);
    expect(existsSync(join(ctx.app, "sleep", "link"))).toBe(true);
  });
});

import { describe, expect, test } from "bun:test";
import { checkQaBrowsers } from "../src/commands/doctor.qa.ts";
import { classify, type ClassifyContext } from "../src/machine/orphans.ts";
import { classifyProcesses } from "../src/machine/process.classify.ts";
import { parsePsRows } from "../src/machine/process.scan.ts";
import { isQaProfile } from "../src/machine/qa.browser.ts";

// test-only command lines
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const QA_TMP = `${CHROME} --headless=new --remote-debugging-port=9477 --user-data-dir=/tmp/claude-501/probe-profile about:blank`;
const QA_DIST = `/usr/bin/chromium --headless --remote-debugging-port=9333 --user-data-dir=/work/repo/dist/qa/profile`;
const NORMAL = `${CHROME} --user-data-dir=/Users/me/Library/Application Support/Google/Chrome`;
const HEADLESS_OWN = `${CHROME} --headless=new --remote-debugging-port=9222 --user-data-dir=/Users/me/.cache/my-profile`;
const CTX: ClassifyContext = { selfPid: 10, selfPpid: 9, roots: [] };
const TMPS = ["/tmp", "/var/folders"];

const ps = (lines: string[]) => lines.map((c, i) => ` ${100 + i} 1 501 1-02:00:00 300000 1.0 S ?? ${c}`).join("\n");
const rows = (lines: string[]) => parsePsRows(ps(lines), 501);

describe("isQaProfile", () => {
  test("headless profile under a temp dir or dist/qa/ is a QA profile", () => {
    expect(isQaProfile(QA_TMP, TMPS)).toBe(true);
    expect(isQaProfile(QA_DIST, TMPS)).toBe(true);
    expect(isQaProfile(`${CHROME} --user-data-dir="/var/folders/ab/T/p"`, TMPS)).toBe(true);
  });
  test("a profile elsewhere, or none, is not", () => {
    expect(isQaProfile(HEADLESS_OWN, TMPS)).toBe(false);
    expect(isQaProfile(`${CHROME} --headless`, TMPS)).toBe(false);
    expect(isQaProfile("chrome --user-data-dir=/tmpfoo/x", TMPS)).toBe(false);
  });
});

describe("QA browser classification", () => {
  test("headless + debugging port + temp profile is listed as 'QA browser left over' and is killable", () => {
    const [o] = classify(rows([QA_TMP]), CTX).orphans;
    expect(o).toMatchObject({ kind: "chrome-headless", qa: true, port: 9477, label: "QA browser left over :9477", status: "leftover" });
    const [p] = classifyProcesses(rows([QA_TMP]), { selfPid: 10, selfPpid: 9, hostPid: null, records: [], dashboards: [], liveBin: null, now: Date.now() });
    expect(p).toMatchObject({ cls: "chrome-headless", killable: true, label: "QA browser left over :9477" });
  });

  test("the owner's normal Chrome (no --headless) is never matched", () => {
    expect(classify(rows([NORMAL]), CTX).orphans).toEqual([]);
  });

  test("headless Chrome with a profile outside temp is a plain leftover, not a QA browser", () => {
    const [o] = classify(rows([HEADLESS_OWN]), CTX).orphans;
    expect(o?.qa).toBeUndefined();
    expect(o?.label).toBe("headless Chrome :9222");
  });
});

describe("doctor QA browser line", () => {
  const scan = (lines: string[]) => async () => ({ supported: true, rows: rows(lines) });
  test("warns with the count, the pids and the fix", async () => {
    const out = await checkQaBrowsers(scan([QA_TMP, QA_DIST, NORMAL]), CTX);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ ok: "warn" });
    expect(out[0]!.label).toStartWith("2 QA browsers left over (pid 100, 101).");
    expect(out[0]!.label).toContain("Fix: stop them on the Machine page or `kill 100 101`");
  });
  test("says nothing when there are none, and warns when ps failed", async () => {
    expect(await checkQaBrowsers(scan([NORMAL]), CTX)).toEqual([]);
    const failed = await checkQaBrowsers(async () => ({ supported: true, rows: [], error: "process scan: ps failed" }), CTX);
    expect(failed[0]!.label).toContain("ps failed");
  });
});

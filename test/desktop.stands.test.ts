import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { compileHelper, DESKTOP_TRIAL, swiftFiles } from "../scripts/build.desktop.ts";

/** The names in native/desktop/trial/StandsTrial.swift. */
const CASES = [
  "2 a pop-up that takes the value",
  "9 a box is done only when it stays on",
  "9 a number that comes late, never, or for a moment",
  "3 a window that moves late, never or elsewhere",
  '4 "List" of a scroll in AppKit',
  '4 "List" of a scroll in SwiftUI',
  '4 "List" of a scroll in web',
  "4 which one of a name",
  "5 a button that something covers, from behind",
  "6 a row far down a long list",
  "7 the last of 40 in a list that only says it scrolled",
  "8 the first line of details in a page",
  "8 a date and a time in a page, from behind",
  "1 flicker, a fade, a line of text and a caret",
  "12 two looks at a window are the same only without a letter or a caret more",
  "5 the look at the step is the second reading",
  "4 it scrolls only in the window that was judged",
  "11 the title ends a wait",
];

describe.skipIf(process.platform !== "darwin")("what a step has reached stands, and what it names is found", () => {
  let build = "", lines: string[] = [], code = -1;
  beforeAll(async () => {
    build = mkdtempSync(join(tmpdir(), "cm-ds-"));
    const trial = join(build, "stands"), main = join(build, "main.swift");
    writeFileSync(main, "standsTest()\n");
    const rest = swiftFiles().filter((path) => basename(path) !== "main.swift");
    const madeUp = ["Clock", "FakeWindow", "ListingTrial", "ControlsTrial", "PlaceTrial", "WindowTrial", "StandsTrial"].map((name) => join(DESKTOP_TRIAL, `${name}.swift`));
    await compileHelper(trial, process.arch === "x64" ? "x86_64" : "arm64", build, "trialversion", [...rest, ...madeUp, main], ["-Onone", "-D", "CM_TRIAL"]);
    const p = Bun.spawnSync([trial], { timeout: 20_000 });
    lines = p.stdout.toString().trim().split("\n"); code = p.exitCode;
    if (code !== 0) console.log(lines.join("\n"), p.stderr.toString());
  }, 120_000);
  afterAll(() => rmSync(build, { recursive: true, force: true }));

  for (const name of CASES) test(name, () => { expect(lines).toContain(`ok   ${name}`); });

  test("no other case, and none failed", () => {
    expect(lines).toHaveLength(CASES.length);
    expect(code).toBe(0);
  });
});

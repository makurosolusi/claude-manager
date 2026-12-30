import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { compileHelper, DESKTOP_SRC, DESKTOP_TRIAL, swiftFiles } from "../scripts/build.desktop.ts";

const CASES = ["1", "2", "3", "4", "5", "6", "6a", "6b", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17", "18", "19", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29", "30", "31", "32", "33", "34", "35", "36", "37", "38", "39", "40", "41", "42", "43", "44", "45", "46", "47", "48", "49", "50", "51", "52", "53", "54", "55", "56", "57", "58"]; // native/desktop/trial/JudgeTrial.swift

test("the rule asks macOS nothing", () => {
  const source = readFileSync(join(DESKTOP_SRC, "Judge.swift"), "utf8");
  expect(source.match(/^import .*$/gm)).toEqual(["import CoreGraphics", "import Foundation"]);
});

describe.skipIf(process.platform !== "darwin")("the rule for the result of a step", () => {
  let build = "", out = "", code = -1;
  beforeAll(async () => {
    build = mkdtempSync(join(tmpdir(), "cm-dj-"));
    const trial = join(build, "judge"), main = join(build, "main.swift");
    writeFileSync(main, "judgeTest()\n");
    const rest = swiftFiles().filter((path) => basename(path) !== "main.swift"); // the comparison of two texts is in there, and it must all fit together
    await compileHelper(trial, process.arch === "x64" ? "x86_64" : "arm64", build, "trialversion", [...rest, join(DESKTOP_TRIAL, "JudgeTrial.swift"), main]); // built as it ships: one case measures how long a look takes
    const p = Bun.spawnSync([trial], { timeout: 20_000 });
    out = p.stdout.toString(); code = p.exitCode;
    if (code !== 0) console.log(out, p.stderr.toString());
  }, 120_000);
  afterAll(() => rmSync(build, { recursive: true, force: true }));

  for (const name of CASES) test(`case ${name}`, () => { expect(out).toMatch(new RegExp(`^ok   ${name} `, "m")); });

  test("no other case, and none failed", () => {
    expect(out.trim().split("\n")).toHaveLength(CASES.length);
    expect(code).toBe(0);
  });
});

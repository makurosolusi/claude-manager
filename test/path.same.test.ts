import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sameFolder } from "../src/storage/path.same.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();

/** Probed once: does the disk under the temp dir take "App" and "app" for one folder? */
const foldsCase = (() => {
  const dir = mkdtempSync(join(tmpdir(), "cm-case-"));
  try {
    mkdirSync(join(dir, "probe"));
    return statSync(join(dir, "PROBE"), { throwIfNoEntry: false }) !== undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

describe("sameFolder", () => {
  test("equal text is one folder, even when it is missing", () => {
    expect(sameFolder(join(home.home, "gone"), join(home.home, "gone"))).toBe(true);
  });

  test("two missing folders that differ in case are not", () => {
    expect(sameFolder(join(home.home, "gone"), join(home.home, "Gone"))).toBe(false);
  });

  test("two different folders are not", () => {
    for (const name of ["one", "two"]) mkdirSync(join(home.home, name));
    expect(sameFolder(join(home.home, "one"), join(home.home, "two"))).toBe(false);
  });

  test.skipIf(!foldsCase)("two spellings are one folder where the disk folds case", () => {
    mkdirSync(join(home.home, "app"));
    expect(sameFolder(join(home.home, "app"), join(home.home, "App"))).toBe(true);
  });

  test.skipIf(foldsCase)("two spellings are two folders where the disk keeps case", () => {
    for (const name of ["app", "App"]) mkdirSync(join(home.home, name));
    expect(sameFolder(join(home.home, "app"), join(home.home, "App"))).toBe(false);
  });
});

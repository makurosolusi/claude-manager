import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createRunDir, KEEP_TEST_TMP_ENV, removeRunDir, RUN_DIR_PREFIX } from "./test.tmp.ts";

const made: string[] = [];
afterEach(() => {
  while (made.length) rmSync(made.pop()!, { recursive: true, force: true });
});

test("createRunDir makes a prefixed folder and points TMPDIR at it", () => {
  const env: NodeJS.ProcessEnv = {};
  const dir = createRunDir(env);
  made.push(dir);
  expect(existsSync(dir)).toBe(true);
  expect(basename(dir).startsWith(RUN_DIR_PREFIX)).toBe(true);
  expect(env.TMPDIR).toBe(dir);
});

test("the preload's run folder holds this process's temp dirs", () => {
  const inner = mkdtempSync(join(tmpdir(), "cm-probe-"));
  expect(basename(dirname(inner)).startsWith(RUN_DIR_PREFIX)).toBe(true);
  rmSync(inner, { recursive: true });
});

test("removeRunDir deletes the folder with its contents", () => {
  const dir = createRunDir({});
  writeFileSync(join(dir, "f"), "x");
  expect(removeRunDir(dir, {})).toBe(true);
  expect(existsSync(dir)).toBe(false);
});

test("CM_KEEP_TEST_TMP=1 keeps the folder and prints its path", () => {
  const dir = createRunDir({});
  made.push(dir);
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(removeRunDir(dir, { [KEEP_TEST_TMP_ENV]: "1" })).toBe(false);
    expect(existsSync(dir)).toBe(true);
    expect(err).toHaveBeenCalledWith(expect.stringContaining(dir));
  } finally {
    err.mockRestore();
  }
});

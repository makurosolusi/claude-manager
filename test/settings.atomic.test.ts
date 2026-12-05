import { afterEach, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSettingsAtomic } from "../src/install/settings.atomic.ts";
import { expectMode, posixOnly } from "./test.platform.ts";

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "cm-atomic-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700); // test-only: a test may have made it read-only
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writes a new file and replaces an existing one, keeping its mode", async () => {
  const dir = scratch();
  const path = join(dir, "settings.json");
  await writeSettingsAtomic(path, "{}\n");
  expect(readFileSync(path, "utf8")).toBe("{}\n");
  chmodSync(path, 0o640);
  await writeSettingsAtomic(path, '{"a":1}\n');
  expect(readFileSync(path, "utf8")).toBe('{"a":1}\n');
  expectMode(path, 0o640);
  expect(readdirSync(dir)).toEqual(["settings.json"]); // no tmp file left behind
});

test("a symlink stays a link: the write lands in its target, beside it", async () => {
  const dir = scratch();
  mkdirSync(join(dir, "real"));
  const real = join(dir, "real", "settings.json");
  const link = join(dir, "settings.json");
  writeFileSync(real, "old");
  symlinkSync(real, link);
  await writeSettingsAtomic(link, "new");
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
  expect(readFileSync(real, "utf8")).toBe("new");
  expect(readdirSync(join(dir, "real"))).toEqual(["settings.json"]);
});

posixOnly("chmod 500").test("a crash before the rename (the tmp file cannot be written) leaves the old file whole", async () => {
  const dir = scratch();
  const path = join(dir, "settings.json");
  const original = JSON.stringify({ big: "x".repeat(100_000) });
  writeFileSync(path, original);
  chmodSync(dir, 0o500); // test-only: the tmp write fails, like a crash or full disk between the two steps
  await expect(writeSettingsAtomic(path, '{"half":')).rejects.toThrow(`write ${path}`);
  expect(readFileSync(path, "utf8")).toBe(original);
  chmodSync(dir, 0o700);
  expect(readdirSync(dir)).toEqual(["settings.json"]);
});

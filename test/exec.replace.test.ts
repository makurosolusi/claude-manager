import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replaceExecutable } from "../src/install/exec.replace.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-replace-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const target = () => join(dir, "claude-manager.exe");
const put = (name: string, text: string) => writeFileSync(join(dir, name), text);

test("POSIX: one rename, nothing left beside it", () => {
  put("claude-manager.exe", "old");
  put("new.tmp", "new");
  replaceExecutable(join(dir, "new.tmp"), target(), "darwin");
  expect(readFileSync(target(), "utf8")).toBe("new");
  expect(readdirSync(dir)).toEqual(["claude-manager.exe"]);
});

test("Windows (injected): the old file moves aside, the new one goes in, old copies are swept", () => {
  put("claude-manager.exe", "old");
  put("claude-manager.exe.old-1", "older"); // left by an earlier update whose binary was still running
  put("claude-manager.exe.old-x.keep", "x"); // still matches the prefix: also swept
  put("other.exe.old-1", "not ours");
  put("new.tmp", "new");
  replaceExecutable(join(dir, "new.tmp"), target(), "win32");
  expect(readFileSync(target(), "utf8")).toBe("new");
  // Nothing here is running, so the copy just moved aside is deleted too.
  expect(readdirSync(dir).sort()).toEqual(["claude-manager.exe", "other.exe.old-1"]);
});

test("Windows (injected): first install, nothing to move aside", () => {
  put("new.tmp", "new");
  replaceExecutable(join(dir, "new.tmp"), target(), "win32");
  expect(readdirSync(dir)).toEqual(["claude-manager.exe"]);
});

test("Windows (injected): a failed rename puts the old file back and says what failed", () => {
  put("claude-manager.exe", "old");
  expect(() => replaceExecutable(join(dir, "missing.tmp"), target(), "win32")).toThrow(`replace ${target()} with ${join(dir, "missing.tmp")}`);
  expect(readFileSync(target(), "utf8")).toBe("old");
  expect(readdirSync(dir)).toEqual(["claude-manager.exe"]);
});

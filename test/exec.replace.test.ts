import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

test("the new file is synced before the rename, its folder after it; Windows syncs no folder", () => {
  for (const platform of ["darwin", "win32"]) {
    put("new.tmp", "new");
    const steps: string[] = [];
    const sync = (path: string) => void steps.push(`sync ${path === dir ? "folder" : path === join(dir, "new.tmp") ? "new" : path}`);
    const rename = (from: string, to: string) => (steps.push("rename"), renameSync(from, to));
    replaceExecutable(join(dir, "new.tmp"), join(dir, `cm-${platform}`), platform, { sync, rename });
    expect(steps).toEqual(platform === "win32" ? ["sync new", "rename"] : ["sync new", "rename", "sync folder"]);
  }
});

test("a disk that can't sync only gets a warning", () => {
  put("new.tmp", "new");
  const warnings: string[] = [];
  const sync = () => { throw Object.assign(new Error("EINVAL: simulated"), { code: "EINVAL" }); };
  replaceExecutable(join(dir, "new.tmp"), target(), "linux", { sync, warn: (m) => warnings.push(m) });
  expect(readFileSync(target(), "utf8")).toBe("new");
  expect(warnings).toHaveLength(2);
});

test("POSIX: the real sync works on a file without write permission and warns about nothing", () => {
  put("new.tmp", "new");
  chmodSync(join(dir, "new.tmp"), 0o555);
  const warnings: string[] = [];
  replaceExecutable(join(dir, "new.tmp"), target(), process.platform, { warn: (m) => warnings.push(m) });
  expect(warnings).toEqual([]);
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

test("Windows (injected): when moving the old file back fails too, the error names both causes", () => {
  put("claude-manager.exe", "old");
  let n = 0;
  const rename = (from: string, to: string) => {
    n++;
    if (n === 1) return renameSync(from, to); // the old file moves aside
    throw new Error(n === 2 ? "new rename failed" : "rollback failed");
  };
  let err: unknown;
  try {
    replaceExecutable(join(dir, "new.tmp"), target(), "win32", { rename, warn: () => {} });
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(AggregateError);
  expect((err as Error).message).toContain("new rename failed");
  expect((err as Error).message).toContain("rollback failed");
  expect((err as AggregateError).errors.map((e: Error) => e.message)).toEqual(["new rename failed", "rollback failed"]);
});

test("Windows (injected): an old copy that can't be swept is logged, and the replace still succeeds", () => {
  put("claude-manager.exe", "old");
  mkdirSync(join(dir, "claude-manager.exe.old-9", "inside"), { recursive: true }); // rm without recursive fails on it
  put("new.tmp", "new");
  const warnings: string[] = [];
  replaceExecutable(join(dir, "new.tmp"), target(), "win32", { warn: (m) => warnings.push(m) });
  expect(readFileSync(target(), "utf8")).toBe("new");
  expect(warnings.length).toBeGreaterThan(0);
  expect(warnings[0]).toContain("could not remove the old executable");
});

const failingRm = (code: string) => () => {
  throw Object.assign(new Error(`${code}: simulated, rm 'x'`), { code });
};

test("Windows (injected): Bun reports a locked running .exe as EFAULT; that stays silent like EBUSY (oven-sh/bun#48811)", () => {
  for (const code of ["EFAULT", "EBUSY", "EPERM", "EACCES"]) {
    const warnings: string[] = [];
    put("claude-manager.exe", "old");
    put("claude-manager.exe.old-1", "running");
    put("new.tmp", "new");
    replaceExecutable(join(dir, "new.tmp"), target(), "win32", { warn: (m) => warnings.push(m), rm: failingRm(code) });
    expect({ code, warnings }).toEqual({ code, warnings: [] });
    expect(readFileSync(target(), "utf8")).toBe("new");
  }
});

test("Windows (injected): any other failure to delete an old copy still warns, and the replace goes on", () => {
  put("claude-manager.exe", "old");
  put("claude-manager.exe.old-1", "x");
  put("new.tmp", "new");
  const warnings: string[] = [];
  replaceExecutable(join(dir, "new.tmp"), target(), "win32", { warn: (m) => warnings.push(m), rm: failingRm("EIO") });
  expect(warnings[0]).toContain("could not remove the old executable");
  expect(readFileSync(target(), "utf8")).toBe("new");
});

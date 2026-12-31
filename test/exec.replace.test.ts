import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inUseByLsof, replaceExecutable, sweepOldCopies } from "../src/install/exec.replace.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-replace-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const target = () => join(dir, "claude-manager.exe");
const put = (name: string, text: string) => writeFileSync(join(dir, name), text);

const names = () => readdirSync(dir).sort();
const keptNames = () => names().filter((n) => n.startsWith("claude-manager.exe.old-"));
const swap = (text: string, io: Parameters<typeof replaceExecutable>[3]) => {
  put("new.tmp", text);
  // No sync: these also run on Windows, where the macOS way of syncing only warns.
  replaceExecutable(join(dir, "new.tmp"), target(), "darwin", { sync: () => {}, ...io });
};

test("Linux: one rename, nothing beside it, nothing linked or asked", () => {
  put("claude-manager.exe", "old");
  put("claude-manager.exe.old-1", "not swept here");
  put("new.tmp", "new");
  const never = () => { throw new Error("must not be called"); };
  replaceExecutable(join(dir, "new.tmp"), target(), "linux", { link: never, inUse: never });
  sweepOldCopies(target(), "linux", { inUse: never });
  expect(readFileSync(target(), "utf8")).toBe("new");
  expect(names()).toEqual(["claude-manager.exe", "claude-manager.exe.old-1"]);
});

test("macOS: a file in use stays beside the new one, the very same file", () => {
  put("claude-manager.exe", "old");
  const ino = statSync(target()).ino;
  swap("new", { inUse: () => true });
  expect(readFileSync(target(), "utf8")).toBe("new");
  expect(keptNames()).toHaveLength(1);
  const kept = join(dir, keptNames()[0]!);
  expect(readFileSync(kept, "utf8")).toBe("old");
  expect(statSync(kept).ino).toBe(ino);
});

test("macOS: a file nothing uses leaves nothing behind; a first install links nothing", () => {
  let links = 0;
  swap("first", { link: () => void links++, inUse: () => false });
  expect(links).toBe(0);
  swap("second", { inUse: () => false });
  expect(readFileSync(target(), "utf8")).toBe("second");
  expect(names()).toEqual(["claude-manager.exe"]);
});

test("macOS: a link that fails only warns once and the replace goes on", () => {
  for (const code of ["EPERM", "ENOTSUP"]) {
    put("claude-manager.exe", "old");
    const warnings: string[] = [];
    const link = () => { throw Object.assign(new Error(`${code}: simulated`), { code }); };
    swap("new", { link, inUse: () => false, warn: (m) => warnings.push(m) });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(code);
    expect(readFileSync(target(), "utf8")).toBe("new");
  }
});

test("macOS: a failed rename leaves the old file at the target, removes the link and throws the rename's error", () => {
  put("claude-manager.exe", "old");
  expect(() => replaceExecutable(join(dir, "missing.tmp"), target(), "darwin", { inUse: () => true })).toThrow("ENOENT");
  expect(readFileSync(target(), "utf8")).toBe("old");
  expect(names()).toEqual(["claude-manager.exe"]);
});

test("macOS: two swaps in the same millisecond keep both files; only the unused one goes later", () => {
  const now = spyOn(Date, "now").mockReturnValue(1000);
  try {
    put("claude-manager.exe", "running");
    const inUse = (path: string) => readFileSync(path, "utf8") !== "unused";
    const warnings: string[] = [];
    swap("unused", { inUse, warn: (m) => warnings.push(m) });
    swap("third", { inUse: () => true, warn: (m) => warnings.push(m) });
    expect(warnings).toEqual([]);
    expect(keptNames()).toEqual(["claude-manager.exe.old-1000", "claude-manager.exe.old-1001"]);
    sweepOldCopies(target(), "darwin", { inUse });
    expect(keptNames()).toEqual(["claude-manager.exe.old-1000"]);
    expect(readFileSync(join(dir, keptNames()[0]!), "utf8")).toBe("running");
  } finally {
    now.mockRestore();
  }
});

test.skipIf(process.platform === "win32")("only lsof's silent exit 1 means unused; every other answer keeps the file, silently", () => {
  const fake = (body: string) => {
    put("lsof", `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, "lsof"), 0o755);
    return join(dir, "lsof");
  };
  expect(inUseByLsof(target(), fake("exit 1"))).toBe(false);
  for (const body of ["echo 42; exit 0", "echo 42; exit 1", "echo broken >&2; exit 1", "exit 2", "exit 0"]) {
    expect({ body, used: inUseByLsof(target(), fake(body)) }).toEqual({ body, used: true });
  }
  expect(inUseByLsof(target(), fake("exec sleep 5"), 100)).toBe(true);
  expect(inUseByLsof(target(), join(dir, "no-lsof"))).toBe(true);
});

test.skipIf(process.platform !== "darwin")("macOS, real lsof: a running program's file is kept until it ends", async () => {
  // A copy of bun, not of a system binary: macOS kills copies of those.
  copyFileSync(process.execPath, target());
  const child = Bun.spawn([target(), "-e", "console.log('up'); setTimeout(() => {}, 30000)"], { stdout: "pipe", stderr: "ignore" });
  try {
    await child.stdout.getReader().read();
    swap("new", {});
    expect(keptNames()).toHaveLength(1);
    child.kill("SIGKILL");
    await child.exited;
    sweepOldCopies(target(), "darwin");
    expect(names()).toEqual(["claude-manager.exe"]);
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
}, 30_000);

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

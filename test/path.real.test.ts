import { afterEach, beforeEach, expect, test } from "bun:test";
import { Glob } from "bun";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realPath, realPathOr, trackRealPaths } from "../src/storage/path.real.ts";

let dir = "";
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "path-real-")));
});
afterEach(() => {
  trackRealPaths(null);
  rmSync(dir, { recursive: true, force: true });
});

test("a symlink resolves to its target, like the JS realpathSync", () => {
  const target = join(dir, "target");
  mkdirSync(target);
  const link = join(dir, "link");
  symlinkSync(target, link);
  expect(realPath(link)).toBe(target);
  expect(realPath(link)).toBe(realpathSync(link));
});

test("/tmp and /private/tmp resolve alike (macOS /tmp is a symlink)", () => {
  expect(realPath("/tmp")).toBe(realpathSync("/tmp"));
  expect(realPath("/private/tmp")).toBe(realpathSync("/private/tmp"));
});

test("a missing path throws ENOENT, and realPathOr hands it back", () => {
  const gone = join(dir, "gone");
  expect(() => realPath(gone)).toThrow(/ENOENT/);
  expect(() => realpathSync(gone)).toThrow(/ENOENT/);
  expect(realPathOr(gone)).toBe(gone);
});

test("a file inside a symlinked dir resolves through the link", () => {
  const real = join(dir, "real");
  mkdirSync(real);
  writeFileSync(join(real, "f.txt"), "x");
  symlinkSync(real, join(dir, "alias"));
  expect(realPath(join(dir, "alias", "f.txt"))).toBe(join(real, "f.txt"));
});

test("tracking overwrites one small file with the time and the path before resolving", () => {
  const crumb = join(dir, "last-realpath.txt");
  trackRealPaths(crumb);
  realPath(dir);
  realPathOr(join(dir, "second"));
  const lines = readFileSync(crumb, "utf8").trim().split("\n");
  expect(lines).toHaveLength(2); // the path line, then who asked
  expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z /);
  expect(lines[0]!.endsWith(join(dir, "second"))).toBe(true);
  expect(lines[1]).toContain("path.real.test.ts");
});

test("a breadcrumb that cannot be written never breaks the resolution", () => {
  trackRealPaths(join(dir, "no-such-dir", "crumb.txt"));
  expect(realPath(dir)).toBe(dir);
});

test("guard: no src file calls the JS realpathSync (it open()s the target and can block the host forever)", () => {
  const offenders: string[] = [];
  for (const file of new Glob("src/**/*.ts").scanSync({ cwd: join(import.meta.dir, "..") })) {
    if (file === "src/storage/path.real.ts") continue;
    const text = readFileSync(join(import.meta.dir, "..", file), "utf8");
    if (/realpathSync\(/.test(text)) offenders.push(file);
  }
  expect(offenders).toEqual([]);
});

test("a privacy-protected path is returned as given and never looked up", () => {
  for (const p of ["/Users/x/Library/Containers/com.apple.notificationcenterui/Data", "/Users/x/Library/Group Containers/g", "/Users/x/Library/Containers"]) {
    expect(realPath(p)).toBe(p); // would throw ENOENT if it were looked up
  }
  expect(() => realPath("/Users/x/Library/Caches/none")).toThrow();
});

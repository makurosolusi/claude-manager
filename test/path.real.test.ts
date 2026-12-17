import { afterEach, beforeEach, expect, test } from "bun:test";
import { Glob } from "bun";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { neverLookUp, realPath, realPathOr, trackRealPaths } from "../src/storage/path.real.ts";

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

// /private exists on macOS only (there /tmp is a symlink into it); on Linux the lstat of /private is ENOENT.
test.skipIf(process.platform !== "darwin")("/tmp and /private/tmp resolve alike (macOS /tmp is a symlink)", () => {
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

// Uses of realpathSync.native still left in src/; each one can open() and block, so none may be added.
// TODO(host-freeze): route these through realPath (path.real.ts owns no other file); telegram.photo.file opens the
// file to read it anyway, the rest only resolve and should switch.
const KNOWN_REALPATH_USERS = [
  "src/claude/text.file.ts",
  "src/claude/pinned.read.ts",
  "src/policy/policy.eval.paths.ts",
  "src/policy/policy.hook.env.ts",
  "src/telegram/telegram.photo.file.ts",
];

test("guard: no src file calls realpathSync, JS or .native (both open() the target and can block the host forever)", () => {
  const offenders: string[] = [];
  for (const file of new Glob("src/**/*.ts").scanSync({ cwd: join(import.meta.dir, "..") })) {
    if (file === "src/storage/path.real.ts" || KNOWN_REALPATH_USERS.includes(file)) continue;
    const text = readFileSync(join(import.meta.dir, "..", file), "utf8");
    if (/realpathSync\s*(\.native\s*)?\(/.test(text)) offenders.push(file);
  }
  expect(offenders).toEqual([]);
});

test("guard: path.real.ts itself never calls realpathSync, statSync or open", () => {
  const text = readFileSync(join(import.meta.dir, "..", "src/storage/path.real.ts"), "utf8").replace(/\/\/.*$|^\s*\/?\*.*$/gm, "");
  expect(text).not.toMatch(/realpathSync|\bstatSync\(|openSync|\bopen\(/);
  expect(text).toMatch(/lstatSync\(/);
});

test("a privacy-protected path is returned as given and never looked up", () => {
  for (const p of ["/Users/x/Library/Containers/com.apple.notificationcenterui/Data", "/Users/x/Library/Group Containers/g", "/Users/x/Library/Containers"]) {
    expect(realPath(p)).toBe(p); // would throw ENOENT if it were looked up
  }
  expect(() => realPath("/Users/x/Library/Caches/none")).toThrow();
});

const onMac = process.platform === "darwin";

test.skipIf(!onMac)("on macOS autofs trigger points are returned as given, never looked up", () => {
  for (const p of ["/home", "/home/someone", "/net", "/net/host/share", "/Network", "/Network/Servers", "/System/Volumes/Data/home/x"]) {
    expect(realPath(p)).toBe(p);
  }
  expect(() => realPath("/homeless-no-such-dir")).toThrow(/ENOENT/); // only the exact segment is guarded
});

test("autofs guarding is macOS only: /home/<user> on Linux (a VPS) is an ordinary folder that is looked up", () => {
  for (const p of ["/home", "/home/indra", "/net/host/share", "/System/Volumes/Data/home/x"]) {
    expect(neverLookUp(p, "darwin")).toBe(true);
    expect(neverLookUp(p, "linux")).toBe(false);
  }
  expect(neverLookUp("/home/indra/Library/Containers/app/Data", "linux")).toBe(true); // privacy folders stay guarded everywhere
  expect(neverLookUp("/homeless", "darwin")).toBe(false);
});

test.skipIf(!onMac)("a link that leads into a never-look-up folder stops there with the rest unresolved", () => {
  symlinkSync("/home", join(dir, "h"));
  expect(realPath(join(dir, "h", "u", "file"))).toBe("/home/u/file");
});

test("parity with realpathSync: chains, relative links, .. through a link, /tmp, /var, trailing slash", () => {
  mkdirSync(join(dir, "a", "b", "c"), { recursive: true });
  writeFileSync(join(dir, "a", "b", "c", "f.txt"), "x");
  symlinkSync(join(dir, "a", "b"), join(dir, "abs")); // absolute target
  symlinkSync("abs/c", join(dir, "rel")); // relative target, through another link
  symlinkSync("rel", join(dir, "chain")); // a chain of three
  symlinkSync("../..", join(dir, "a", "b", "c", "up")); // relative with ..
  const cases = [
    join(dir, "chain", "f.txt"),
    join(dir, "rel"),
    join(dir, "a", "b", "c", "up", "b", ".", "c"),
    join(dir, "a", "b", "c", "up"),
    join(dir, "chain") + "/",
    "/tmp",
    "/var",
    "/tmp/",
    "/",
  ];
  for (const p of cases) {
    expect(realPath(p)).toBe(realpathSync(p));
    expect(realPath(p)).toBe(realpathSync.native(p));
  }
  expect(realPath(join(dir, "a", "b", "c", "up"))).toBe(join(dir, "a")); // a target's .. is physical
  // The input's .. is lexical. Asserted directly: Bun 1.4.5's realpathSync.native returns the physical parent here, so the two Bun variants disagree.
  expect(realPath(`${dir}/rel/..`)).toBe(realPath(dir));
});

test("a relative input resolves against the working directory", () => {
  mkdirSync(join(dir, "w", "x"), { recursive: true });
  symlinkSync("w", join(dir, "lw"));
  const cwd = process.cwd();
  process.chdir(join(dir, "lw"));
  try {
    for (const p of ["x", "./x/..", "..", "../lw/x"]) expect(realPath(p)).toBe(realpathSync(p));
  } finally {
    process.chdir(cwd);
  }
});

test("errors match realpathSync: ENOENT for a missing segment, ENOTDIR for a file used as a dir", () => {
  writeFileSync(join(dir, "file"), "x");
  symlinkSync(join(dir, "nowhere"), join(dir, "dangling"));
  for (const p of [join(dir, "gone", "deeper"), join(dir, "dangling")]) {
    expect(() => realpathSync(p)).toThrow(/ENOENT/);
    expect(() => realPath(p)).toThrow(expect.objectContaining({ code: "ENOENT" }));
  }
  for (const p of [join(dir, "file", "x"), join(dir, "file") + "/"]) {
    // Asserted directly: realpathSync no longer throws ENOTDIR here in Bun 1.4.5, POSIX still requires it.
    expect(() => realPath(p)).toThrow(expect.objectContaining({ code: "ENOTDIR" }));
  }
});

test("a symlink cycle fails with ELOOP", () => {
  symlinkSync(join(dir, "loop-b"), join(dir, "loop-a"));
  symlinkSync(join(dir, "loop-a"), join(dir, "loop-b"));
  symlinkSync("self", join(dir, "self"));
  for (const p of [join(dir, "loop-a"), join(dir, "self", "x")]) {
    expect(() => realpathSync(p)).toThrow(/ELOOP/);
    expect(() => realPath(p)).toThrow(expect.objectContaining({ code: "ELOOP" }));
  }
});

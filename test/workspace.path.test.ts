import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { confine, resolveRoot, rootProblem, SENSITIVE_HOME_DIRS } from "../src/server/workspace.path.ts";
import { useTempHome } from "./test.home.ts";
import { isWin } from "./test.platform.ts";

const ctx = useTempHome();

function project() {
  const cwd = join(ctx.home, "code", "proj");
  mkdirSync(join(cwd, "src"), { recursive: true });
  mkdirSync(join(cwd, ".git"), { recursive: true });
  writeFileSync(join(cwd, "src", "a.txt"), "a");
  return { cwd, root: resolveRoot(cwd, [cwd]) };
}

describe("resolveRoot", () => {
  test("refuses unknown folders, the home folder and /", () => {
    const { cwd } = project();
    expect(() => resolveRoot(join(cwd, "src"), [cwd])).toThrow("not a known project");
    expect(() => resolveRoot(ctx.home, [ctx.home])).toThrow("home folder");
    expect(() => resolveRoot("/", ["/"])).toThrow("home folder");
  });

  test("returns the real path of a known project", () => {
    const { cwd, root } = project();
    expect(root.endsWith(join("code", "proj"))).toBe(true);
    expect(resolveRoot(cwd, [cwd])).toBe(root);
  });
});

describe("rootProblem", () => {
  test("refuses every parent of the home folder and the system roots", () => {
    expect(rootProblem(dirname(ctx.home))).toContain("not projects");
    for (const r of ["/etc", "/usr", "/bin", "/sbin", "/var", "/private", "/tmp", "/Library", "/System", "/opt"]) {
      if (existsSync(r)) expect(rootProblem(r)).not.toBeNull();
    }
  });

  test("allows a folder inside /tmp and one inside the home folder", () => {
    const dir = mkdtempSync(join(isWin ? tmpdir() : "/tmp", "cm-root-")); // Windows has no /tmp; its temp folder is under the home
    try {
      expect(rootProblem(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true });
    }
    expect(rootProblem(project().cwd)).toBeNull();
  });

  test("refuses a sensitive dot-dir of home and anything inside it, but not a lookalike", () => {
    for (const d of SENSITIVE_HOME_DIRS) {
      mkdirSync(join(ctx.home, d, "sub"), { recursive: true });
      expect(rootProblem(join(ctx.home, d))).toContain("credentials");
      expect(rootProblem(join(ctx.home, d, "sub"))).toContain("credentials");
    }
    mkdirSync(join(ctx.home, ".sshx"), { recursive: true });
    expect(rootProblem(join(ctx.home, ".sshx"))).toBeNull();
  });
});

describe("confine", () => {
  test("accepts nested and not-yet-existing paths", () => {
    const { root } = project();
    expect(confine(root, "src/a.txt", false)).toBe(join(root, "src/a.txt"));
    expect(confine(root, "new/dir/b.txt", true)).toBe(join(root, "new/dir/b.txt"));
  });

  test("refuses .., absolute paths, ~ and NUL", () => {
    const { root } = project();
    expect(() => confine(root, "../x", false)).toThrow('".."');
    expect(() => confine(root, "src/../../x", false)).toThrow('".."');
    expect(() => confine(root, "/etc/passwd", false)).toThrow("relative");
    expect(() => confine(root, "~/x", false)).toThrow("relative");
    expect(() => confine(root, "a\0b", false)).toThrow("NUL");
  });

  test("refuses a symlink that leads outside, for reads and writes, even a dangling one", () => {
    const { cwd, root } = project();
    const outside = join(ctx.home, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "s");
    symlinkSync(outside, join(cwd, "link"));
    symlinkSync(join(outside, "missing.txt"), join(cwd, "dangling"));
    expect(() => confine(root, "link/secret.txt", false)).toThrow("outside");
    expect(() => confine(root, "link/new.txt", true)).toThrow("outside");
    expect(() => confine(root, "dangling", true)).toThrow("outside");
  });

  test("allows a symlink that stays inside the root", () => {
    const { cwd, root } = project();
    symlinkSync(join(cwd, "src"), join(cwd, "alias"));
    expect(confine(root, "alias/a.txt", false)).toBe(join(root, "alias/a.txt"));
  });

  test("a symlink inside the project that points into .git cannot be written through, even to a new file", () => {
    const { cwd, root } = project();
    mkdirSync(join(cwd, ".git", "hooks"), { recursive: true });
    mkdirSync(join(cwd, "docs"));
    symlinkSync(join(cwd, ".git", "hooks"), join(cwd, "docs", "h"));
    expect(() => confine(root, "docs/h/pre-commit", true)).toThrow(".git");
    expect(() => confine(root, "docs/h/new/dir/x", true)).toThrow(".git");
    expect(() => confine(root, "docs/h", true)).toThrow(".git");
    expect(confine(root, "docs/h/pre-commit", false)).toBe(join(root, "docs/h/pre-commit")); // reading stays allowed
  });

  test("a name that merely starts with two dots is a name, not a parent", () => {
    const { cwd, root } = project();
    writeFileSync(join(cwd, "..foo"), "x");
    expect(confine(root, "..foo", false)).toBe(join(root, "..foo"));
    expect(() => confine(root, "../foo", false)).toThrow("..");
  });

  test("refuses writes into .git (any case) but allows reading it", () => {
    const { root } = project();
    expect(() => confine(root, ".git/config", true)).toThrow(".git");
    expect(() => confine(root, "sub/.GIT/hooks/x", true)).toThrow(".git");
    expect(confine(root, ".git", false)).toBe(join(root, ".git"));
  });
});

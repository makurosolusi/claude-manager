import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { confine, namedRootProblem, resolveRoot, systemRoots, windowsNameProblem } from "../src/server/workspace.path.ts";
import { useTempHome } from "./test.home.ts";

// Windows confinement, run anywhere: the platform is injected and Windows paths go through path.win32.
const ctx = useTempHome();
const ENV = { SystemDrive: "C:", SystemRoot: "C:\\Windows", ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", ProgramData: "C:\\ProgramData" }; // test-only
const HOME = "C:\\Users\\x";
const TMP = "C:\\Users\\x\\AppData\\Local\\Temp";
const named = (real: string, env: NodeJS.ProcessEnv = ENV) => namedRootProblem(real, HOME, "win32", env, TMP);

function project() {
  const cwd = join(ctx.home, "code", "proj");
  mkdirSync(join(cwd, "src"), { recursive: true });
  writeFileSync(join(cwd, "src", "a.txt"), "a");
  return resolveRoot(cwd, [cwd]);
}

describe("confine on win32", () => {
  test.each([
    ["a.txt:x", ":"], ["src/a.txt::$DATA", ":"], ["C:foo", ":"], ["C:\\Windows", ":"], [".git.", "dot or a space"], ["src/x ", "dot or a space"],
    ["NUL", "device"], ["nul.txt", "device"], ["CON", "device"], ["src/Com1.log", "device"], ["lpt9", "device"], ["aux .txt", "device"],
    ["\\\\server\\share\\x", "UNC"], ["\\\\?\\C:\\x", "UNC"], ["//server/share", "UNC"], ["..\\..\\x", '".."'], ["src\\..\\..", '".."'],
  ])("refuses %j", (rel, why) => {
    const root = project();
    expect(() => confine(root, rel, false, "win32")).toThrow(why);
    expect(() => confine(root, rel, true, "win32")).toThrow(why);
  });

  test("refuses writes through a short name, keeps ordinary names", () => {
    const root = project();
    expect(() => confine(root, "GIT~1/hooks/pre-commit", true, "win32")).toThrow("short");
    expect(confine(root, "GIT~1", false, "win32")).toBe(join(root, "GIT~1"));
    for (const rel of ["src/a.txt", "console.log", "nullable.ts", "com10", "a.b.c", "./src", ".env"]) expect(confine(root, rel, true, "win32")).toBe(join(root, rel));
  });

  test("the Windows rules are win32 only", () => {
    expect(confine(project(), "a.txt:x", true, "darwin")).toEndWith("a.txt:x");
    expect(windowsNameProblem("nul", false)).toContain("device");
  });
});

describe("project roots on win32", () => {
  test("drive roots, UNC share roots, home and its parents, any case", () => {
    for (const p of ["C:\\", "D:\\", "c:\\", "\\\\srv\\share\\", "C:\\Users", "c:\\users\\X"]) expect([p, named(p)]).toEqual([p, "the home folder, its parents and / are not projects"]);
  });

  test("system roots from the environment, with defaults, any case", () => {
    for (const p of ["C:\\Windows", "c:\\WINDOWS", "C:\\Program Files", "C:\\Program Files (x86)", "C:\\ProgramData"]) expect([p, named(p)]).toEqual([p, "system folders are not projects"]);
    expect(named("D:\\Win", { SystemRoot: "D:\\Win" })).toBe("system folders are not projects");
    expect(named("C:\\program files (x86)", {})).toBe("system folders are not projects");
    expect(systemRoots("win32", { SystemDrive: "E:" })).toEqual(["E:\\Windows", "E:\\Program Files", "E:\\Program Files (x86)", "E:\\ProgramData"]);
    expect(systemRoots("linux", ENV)).toContain("/etc");
  });

  test("AppData is off limits, except subfolders of the temp folder", () => {
    for (const p of ["C:\\Users\\x\\AppData", "c:\\users\\x\\appdata\\Roaming\\app", "C:\\Users\\x\\.SSH", TMP]) expect([p, named(p)]).toEqual([p, "folders that hold credentials or settings are not projects"]);
    expect(named(`${TMP}\\proj`)).toBeNull();
  });

  test("ordinary folders are projects", () => {
    for (const p of ["C:\\Users\\x\\code\\app", "D:\\work\\app", "C:\\Windows.old\\x", "C:\\dev"]) expect([p, named(p)]).toEqual([p, null]);
  });
});

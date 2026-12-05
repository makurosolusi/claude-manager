import { describe, expect, test } from "bun:test";
import { type Config, parseConfig } from "../src/config/config.store.ts";
import { addHidden, assertHiddenList, hiddenBuild, invalidHidden, isHidden, MAX_HIDDEN_PROJECTS, normalizeHiddenPath, removeHidden, sanitizeHidden } from "../src/projects/projects.hidden.ts";

const base = { tiers: {}, roleModels: {}, customRoles: {}, disabledRoles: [], storePromptText: true } as unknown as Config;
const build = (cfg: Config, add: string[], remove: string[] = []) => hiddenBuild(add, remove)(cfg, {} as never) as Config;

describe("normalizeHiddenPath", () => {
  test("Windows: drive and UNC paths normalize with backslashes; drive-relative and drive roots are refused", () => {
    expect(normalizeHiddenPath("C:\\work\\.\\app\\..\\api\\", "win32")).toBe("C:\\work\\api");
    expect(normalizeHiddenPath("d:/work/app", "win32")).toBe("d:\\work\\app");
    expect(normalizeHiddenPath("\\\\srv\\share\\app", "win32")).toBe("\\\\srv\\share\\app");
    expect(() => normalizeHiddenPath("C:work", "win32")).toThrow("must be absolute");
    expect(() => normalizeHiddenPath("C:\\", "win32")).toThrow("drive root");
    expect(() => normalizeHiddenPath("C:\\work", "linux")).toThrow("must be absolute");
  });

  test("resolves . and .., drops trailing slashes, keeps symlinks unresolved", () => {
    expect(normalizeHiddenPath("/a/b/", "linux")).toBe("/a/b");
    expect(normalizeHiddenPath("/a/./b/../c//", "linux")).toBe("/a/c");
    expect(normalizeHiddenPath("//a", "linux")).toBe("/a"); // POSIX rules: on Windows `//a` starts a UNC path
  });
  test("rejects relative, root, NUL, over-long and non-string input", () => {
    for (const bad of ["a/b", "", "/", "//", "/a/..", "/..", "/a\0b", `/${"x".repeat(4096)}`, 5, null]) {
      expect(() => normalizeHiddenPath(bad)).toThrow();
    }
    expect(normalizeHiddenPath(`/${"x".repeat(4095)}`)).toHaveLength(4096);
  });
});

describe("sanitizeHidden", () => {
  test("keeps normalized absolute paths, drops the rest and names each dropped entry", () => {
    const r = sanitizeHidden(["/b/", "/a", "/a", "~/old", "rel", "/", 5, null, "/x\0", `/${"x".repeat(4096)}`]);
    expect(r.hidden).toEqual(["/a", "/b"]);
    expect(r.invalid).toHaveLength(7);
    expect(r.invalid.slice(0, 4)).toEqual(["~/old", "rel", "/", "5"]);
    expect(r.invalid[6]!.length).toBeLessThanOrEqual(81); // long entries are truncated
  });
  test("absent is clean; a non-array is one invalid entry", () => {
    expect(sanitizeHidden(undefined)).toEqual({ hidden: [], invalid: [] });
    expect(sanitizeHidden({ a: 1 })).toEqual({ hidden: [], invalid: ['{"a":1}'] });
  });
  test("parseConfig applies it, so a hand-edited file never carries bad entries into a later write", () => {
    const cfg = parseConfig(JSON.stringify({ hiddenProjects: ["/ok", "~/old"] }), "x");
    expect(cfg.hiddenProjects).toEqual(["/ok"]);
    expect(parseConfig(JSON.stringify({ hiddenProjects: 3 }), "x")).not.toHaveProperty("hiddenProjects");
    expect(invalidHidden(JSON.stringify({ hiddenProjects: ["/ok", "bad"] }))).toEqual(["bad"]);
  });
});

describe("isHidden", () => {
  test("an entry hides itself and everything under it, not siblings sharing a prefix", () => {
    expect(isHidden("/a/b", ["/a/b"])).toBe(true);
    expect(isHidden("/a/b/c", ["/a/b"])).toBe(true);
    expect(isHidden("/a/bc", ["/a/b"])).toBe(false);
    expect(isHidden("/a", ["/a/b"])).toBe(false);
    expect(isHidden("(unknown)", ["/a/b"])).toBe(false);
  });
  test("on Windows a folder nests with \\ too; on Unix a \\ is part of the name", () => {
    expect(isHidden("C:\\w\\a\\sub", ["C:\\w\\a"], "win32")).toBe(true);
    expect(isHidden("C:\\w\\ab", ["C:\\w\\a"], "win32")).toBe(false);
    expect(isHidden("/w/a\\sub", ["/w/a"], "linux")).toBe(false);
  });
});

describe("addHidden / removeHidden", () => {
  test("sorts, dedupes and normalizes", () => {
    expect(addHidden(["/z"], ["/b/", "/a", "/b", "/z"])).toEqual(["/a", "/b", "/z"]);
  });
  test("a hidden ancestor covers a child that was never added", () => {
    const list = addHidden([], ["/a/b"]);
    expect(isHidden("/a/b/deep/er", list)).toBe(true);
    expect(removeHidden(list, ["/a/b/c"])).toEqual(["/a/b"]); // exact entries only
  });
  test("remove drops exact entries and ignores unknown ones", () => {
    expect(removeHidden(["/a", "/b"], ["/a/", "/nope"])).toEqual(["/b"]);
  });
  test("caps the list at MAX_HIDDEN_PROJECTS", () => {
    const full = Array.from({ length: MAX_HIDDEN_PROJECTS }, (_, i) => `/p/${String(i).padStart(4, "0")}`);
    expect(addHidden(full, ["/p/0000"])).toHaveLength(MAX_HIDDEN_PROJECTS);
    expect(() => addHidden(full, ["/extra"])).toThrow(/500/);
  });
});

describe("assertHiddenList", () => {
  test("accepts normalized lists and rejects the rest", () => {
    expect(() => assertHiddenList(["/a", "/b"])).not.toThrow();
    for (const bad of ["/a", ["/a/"], ["rel"], ["/"], [1], Array.from({ length: MAX_HIDDEN_PROJECTS + 1 }, (_, i) => `/p${i}`)]) {
      expect(() => assertHiddenList(bad)).toThrow();
    }
  });
});

describe("hiddenBuild", () => {
  test("adds sorted, omits the key when emptied, returns the same object when unchanged", () => {
    const one = build(base, ["/b", "/a"]);
    expect(one.hiddenProjects).toEqual(["/a", "/b"]);
    expect(build(one, [], ["/a", "/b"])).not.toHaveProperty("hiddenProjects");
    expect(build(one, ["/a"])).toBe(one);
    expect(build(base, [], ["/a"])).toBe(base);
  });
  test("a malformed stored list is a 400-style error naming the entry", () => {
    expect(() => build({ ...base, hiddenProjects: ["/ok", "/bad/"] }, ["/x"])).toThrow(/hiddenProjects\[1\]/);
  });
});

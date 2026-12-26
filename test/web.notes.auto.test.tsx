import { describe, expect, test } from "bun:test";
import { chooseLast, nextPick, readLast, writeLast } from "../src/web/lib/last.opened.ts";
import { learnProjectNames, newestFirst, projectNamer } from "../src/web/lib/notes.view.ts";

const store = () => {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
};

describe("which note opens by itself", () => {
  const ids = newestFirst([{ id: "old", updated: "2026-12-01T00:00:00Z" }, { id: "new", updated: "2026-12-20T00:00:00Z" }]);
  test("the one opened last in this browser, else the newest; one that is gone falls back", () => {
    const s = store();
    expect(chooseLast(ids, readLast("k", s))).toBe("new");
    writeLast("k", "old", s);
    expect(chooseLast(ids, readLast("k", s))).toBe("old");
    expect(chooseLast(ids, "deleted")).toBe("new");
    expect(chooseLast([], "old")).toBeNull();
  });
  test("the address wins, the kept one stays, and after a trash the next one opens", () => {
    expect(nextPick("old", "new", ids, null, [])).toBe("old");
    expect(nextPick(null, "old", ids, null, [])).toBe("old");
    expect(nextPick("old", "old", ids, "old", ["old"])).toBe("new");
    expect(nextPick(null, null, undefined, "old", [])).toBeNull();
  });
  test("blocked storage remembers nothing and does not throw", () => {
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(() => writeLast("k", "a", blocked)).not.toThrow();
    expect(readLast("k", blocked)).toBeNull();
  });
});

describe("a note's project in plain words", () => {
  test("a key outside home is never shown raw", () => {
    expect(projectNamer([])("-tmp-ux-audit-Projects-acme-web")).toBe("acme-web");
    expect(projectNamer([])("-tmp-scratch")).toBe("tmp-scratch");
  });
  test("the name Memory uses wins over the key, worktrees under their project; an open folder wins over both", () => {
    learnProjectNames([{ key: "-tmp-a-shop", name: "a/shop", worktrees: [{ key: "-tmp-a-shop--claude-worktrees-x" }] }]);
    expect(projectNamer([])("-tmp-a-shop")).toBe("a/shop");
    expect(projectNamer([])("-tmp-a-shop--claude-worktrees-x")).toBe("a/shop");
    expect(projectNamer([{ id: "/tmp/a/shop", name: "shop" }])("-tmp-a-shop")).toBe("shop");
  });
});

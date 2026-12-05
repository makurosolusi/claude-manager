import { describe, expect, test } from "bun:test";
import { topLevel } from "../src/web/components/workspace.tree.ops.tsx";
import { addMentions, isMentionDrag, isOsFileDrag, MENTION_MAX, MENTION_MIME, middleEllipsis, projectPath, readMentionDrag, setMentionDrag, withMentions, type Mention } from "../src/web/lib/workspace.mention.ts";
import { clickSelect, EMPTY_SELECTION, extendTo, selectAll, toggleKey, visibleSelected } from "../src/web/lib/workspace.selection.ts";

const ORDER = ["a", "b", "c", "d", "e"];
const keys = (s: { keys: ReadonlySet<string> }) => [...s.keys].sort();

describe("tree selection", () => {
  test("a plain click selects only that row and anchors there", () => {
    const s = clickSelect(clickSelect(EMPTY_SELECTION, ORDER, "a"), ORDER, "c");
    expect(keys(s)).toEqual(["c"]);
    expect(s.anchor).toBe("c");
  });
  test("⌘/Ctrl-click toggles a row in and out and moves the anchor", () => {
    let s = clickSelect(EMPTY_SELECTION, ORDER, "a");
    s = clickSelect(s, ORDER, "c", { toggle: true });
    expect(keys(s)).toEqual(["a", "c"]);
    s = clickSelect(s, ORDER, "a", { toggle: true });
    expect(keys(s)).toEqual(["c"]);
    expect(s.anchor).toBe("a");
  });
  test("Shift-click selects the visible range from the anchor, either direction, keeping the anchor", () => {
    let s = clickSelect(EMPTY_SELECTION, ORDER, "b");
    s = clickSelect(s, ORDER, "d", { range: true });
    expect(keys(s)).toEqual(["b", "c", "d"]);
    s = clickSelect(s, ORDER, "a", { range: true });
    expect(keys(s)).toEqual(["a", "b"]);
    expect(s.anchor).toBe("b");
  });
  test("Shift-click with no anchor selects just that row", () => {
    expect(keys(clickSelect(EMPTY_SELECTION, ORDER, "c", { range: true }))).toEqual(["c"]);
  });
  test("Space toggles; Shift+arrows extend from the anchor, or from the row focus left", () => {
    expect(keys(toggleKey(toggleKey(EMPTY_SELECTION, "b"), "b"))).toEqual([]);
    let s = extendTo(EMPTY_SELECTION, ORDER, "b", "c");
    expect(keys(s)).toEqual(["b", "c"]);
    s = extendTo(s, ORDER, "c", "d");
    expect(keys(s)).toEqual(["b", "c", "d"]);
    s = extendTo(s, ORDER, "d", "a");
    expect(keys(s)).toEqual(["a", "b"]);
  });
  test("⌘A selects every visible row; a hidden row drops out of the selection's visible list", () => {
    expect(keys(selectAll(ORDER))).toEqual(ORDER);
    expect(visibleSelected(selectAll(ORDER), ["e", "a"])).toEqual(["e", "a"]);
    expect(selectAll([]).anchor).toBeNull();
  });
});

describe("drag payload", () => {
  const fakeDT = () => {
    const data = new Map<string, string>();
    return { setData: (t: string, v: string) => data.set(t, v), getData: (t: string) => data.get(t) ?? "", effectAllowed: "all", data } as unknown as DataTransfer & { data: Map<string, string> };
  };
  test("round-trips through the custom type as a copy", () => {
    const dt = fakeDT();
    const items: Mention[] = [{ path: "src/a.ts", kind: "file" }, { path: "docs", kind: "dir" }];
    setMentionDrag(dt, items);
    expect(dt.effectAllowed).toBe("copy");
    expect(readMentionDrag(dt.getData(MENTION_MIME))).toEqual(items);
  });
  test("paths that could leave the project, and malformed entries, are dropped", () => {
    const raw = JSON.stringify([
      { path: "/etc/passwd", kind: "file" }, { path: "../secret", kind: "file" }, { path: "a/../../b", kind: "file" }, { path: "~/x", kind: "file" },
      { path: "C:\\x", kind: "file" }, { path: "a\0b", kind: "file" }, { path: "", kind: "dir" }, { path: "ok.ts", kind: "link" }, { path: 3, kind: "file" }, null,
      { path: "src/", kind: "dir" },
    ]);
    expect(readMentionDrag(raw)).toEqual([{ path: "src", kind: "dir" }]);
    expect(readMentionDrag("not json")).toEqual([]);
    expect(readMentionDrag('{"path":"a"}')).toEqual([]);
  });
  test("projectPath keeps ordinary relative paths, dot-names included", () => {
    expect(projectPath("a/.env.example")).toBe("a/.env.example");
    expect(projectPath("..foo/bar")).toBe("..foo/bar");
    expect(projectPath("a//b")).toBeNull();
  });
  test("an internal drag is never an OS file drag, and the other way round", () => {
    expect(isMentionDrag([MENTION_MIME])).toBe(true);
    expect(isOsFileDrag([MENTION_MIME])).toBe(false);
    expect(isOsFileDrag(["Files"])).toBe(true);
    expect(isMentionDrag(["Files"])).toBe(false);
    expect(isOsFileDrag(["text/plain"])).toBe(false);
  });
});

describe("chips", () => {
  const m = (path: string, kind: Mention["kind"] = "file"): Mention => ({ path, kind });
  test("duplicates are ignored, order kept", () => {
    const r = addMentions([m("a")], [m("b"), m("a"), m("b")]);
    expect(r.items.map((x) => x.path)).toEqual(["a", "b"]);
    expect(r.notice).toBeNull();
  });
  test("the list stops at the cap and says how many were left out", () => {
    const many = Array.from({ length: MENTION_MAX + 2 }, (_, i) => m(`f${i}`));
    const r = addMentions([], many);
    expect(r.items).toHaveLength(MENTION_MAX);
    expect(r.notice).toBe(`A message can mention up to ${MENTION_MAX} files and folders; 2 more were not added.`);
    expect(addMentions([m("a")], [m("b"), m("c")], 2).notice).toContain("1 more was not added");
  });
  test("chips go before the text as @path mentions; folders end in a slash", () => {
    expect(withMentions("explain these", [m("src/a.ts"), m("docs", "dir")])).toBe("@src/a.ts @docs/ explain these");
    expect(withMentions("hi", [])).toBe("hi");
    expect(withMentions("", [m("a")])).toBe("@a ");
  });
  test("long paths are cut in the middle, keeping the file name", () => {
    expect(middleEllipsis("src/a.ts")).toBe("src/a.ts");
    const cut = middleEllipsis("src/web/components/deeply/nested/folder/workspace.composer.tsx");
    expect(cut).toHaveLength(40);
    expect(cut.startsWith("src/")).toBe(true);
    expect(cut.endsWith("workspace.composer.tsx")).toBe(true);
    expect(cut).toContain("…");
  });
});

describe("deleting a selection", () => {
  const it = (path: string, kind: "file" | "dir" = "file") => ({ name: path.split("/").pop()!, path, kind, size: null, mtime: null });
  test("items inside a selected folder are not deleted twice", () => {
    expect(topLevel([it("src", "dir"), it("src/a.ts"), it("srcx/b.ts"), it("README.md")]).map((i) => i.path)).toEqual(["src", "srcx/b.ts", "README.md"]);
  });
});

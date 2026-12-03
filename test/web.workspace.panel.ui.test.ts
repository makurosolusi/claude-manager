import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileKind } from "../src/web/components/workspace.file.icon.tsx";
import { renamedPath, selectionFor, withoutTabs, withTab } from "../src/web/lib/workspace.panel.ts";
import { DEFAULT_IGNORED, filterRows, flatten, parseIgnore, type DirState } from "../src/web/lib/workspace.tree.ts";

const item = (path: string, kind: "file" | "dir" = "file") => ({ name: path.split("/").pop()!, path, kind, size: null, mtime: null });
const dir = (items: ReturnType<typeof item>[]): DirState => ({ items, next: null, loading: false, error: null });
const paths = (rows: ReturnType<typeof flatten>) => rows.map((r) => (r.type === "item" ? r.item.path : r.kind));

describe("ignored folders", () => {
  const dirs = { "": dir([item("dist", "dir"), item("src", "dir"), item("node_modules", "dir"), item("README.md")]) };
  test("build output and dependencies go last and are marked ignored; the rest keep their order", () => {
    const rows = flatten(dirs, new Set());
    expect(paths(rows)).toEqual(["src", "README.md", "dist", "node_modules"]);
    expect(rows.map((r) => r.type === "item" && r.ignored)).toEqual([false, false, true, true]);
  });
  test(".gitignore adds its plain names; globs, negations, nested paths and comments are skipped", () => {
    expect(parseIgnore("# deps\n/out/\n.cache\n*.log\n!keep\nsrc/gen\n\n tmp \n")).toEqual(["out", ".cache", "tmp"]);
    const rows = flatten({ "": dir([item("out", "dir"), item("app.ts")]) }, new Set(), new Set([...DEFAULT_IGNORED, "out"]));
    expect(paths(rows)).toEqual(["app.ts", "out"]);
  });
});

describe("filter", () => {
  const dirs = { "": dir([item("src", "dir"), item("notes.md")]), src: dir([item("src/lib", "dir"), item("src/main.ts")]), "src/lib": dir([item("src/lib/note.ts")]) };
  const all = flatten(dirs, new Set(["src", "src/lib"]));
  test("keeps matching names with the folders above them, any case", () => {
    expect(paths(filterRows(all, "NOTE"))).toEqual(["src", "src/lib", "src/lib/note.ts", "notes.md"]);
    expect(paths(filterRows(all, "main"))).toEqual(["src", "src/main.ts"]);
  });
  test("an empty query keeps every row; no match gives none", () => {
    expect(filterRows(all, "  ")).toHaveLength(all.length);
    expect(filterRows(all, "zzz")).toEqual([]);
  });
});

describe("editor tabs", () => {
  test("opening adds a tab once", () => {
    expect(withTab(["a.ts"], "b.ts")).toEqual(["a.ts", "b.ts"]);
    expect(withTab(["a.ts", "b.ts"], "a.ts")).toEqual(["a.ts", "b.ts"]);
  });
  test("closing the active tab shows its right neighbour, else the left one, else nothing", () => {
    expect(withoutTabs(["a", "b", "c"], "b", "b")).toEqual({ files: ["a", "c"], active: "c" });
    expect(withoutTabs(["a", "b", "c"], "c", "c")).toEqual({ files: ["a", "b"], active: "b" });
    expect(withoutTabs(["a"], "a", "a")).toEqual({ files: [], active: null });
    expect(withoutTabs(["a", "b"], "a", "b")).toEqual({ files: ["a"], active: "a" });
  });
  test("deleting a folder closes every tab inside it, but not a sibling with the same prefix", () => {
    expect(withoutTabs(["src/a.ts", "src2/b.ts", "src/x/c.ts"], "src/x/c.ts", "src")).toEqual({ files: ["src2/b.ts"], active: "src2/b.ts" });
  });
  test("a rename moves the file and anything inside a renamed folder", () => {
    expect(renamedPath("src/a.ts", "src/a.ts", "src/b.ts")).toBe("src/b.ts");
    expect(renamedPath("src/x/c.ts", "src", "lib")).toBe("lib/x/c.ts");
    expect(renamedPath("src2/c.ts", "src", "lib")).toBe("src2/c.ts");
  });
});

describe("file icons", () => {
  test("by full name first, then by extension, else a plain file", () => {
    expect(fileKind("Dockerfile")).toBe(fileKind("x.env"));
    expect(fileKind("a.TSX")).toBe(fileKind("b.ts"));
    expect(fileKind("README.md")).not.toBe(fileKind("a.ts"));
    expect(fileKind(".env.local")).toBe(fileKind("Dockerfile"));
    expect(fileKind("LICENSE")).toBe(fileKind("x.unknownext"));
  });
});

describe("editor tab switch keeps the text in view", () => {
  // Repro (browser QA): open a.ts, switch to Files, open b.md, go back to a.ts and type. Monaco was laid out at 5 px while its tab
  // was hidden and automaticLayout caught up a frame late, so the first keystroke scrolled the code sideways ("rt { greet }").
  // The suite has no DOM for Monaco, so this reads the source like the other Workspace QA regressions.
  const src = (f: string) => readFileSync(join(import.meta.dir, "..", "src", "web", f), "utf8");
  test("the shown tab re-measures its editor before paint and resets the sideways scroll when the text fits", () => {
    expect(src("components/workspace.editor.tsx")).toMatch(/useLayoutEffect\(\(\) => \{ if \(active && state === "ready"\) handle\.current\?\.relayout\(\); \}, \[active/);
    expect(src("components/workspace.panel.tsx")).toContain('active={open && tab === "editor" && p === file}');
    expect(src("components/workspace.monaco.ts")).toMatch(/editor\.layout\(\);\s+if \(editor\.getScrollWidth\(\) <= editor\.getLayoutInfo\(\)\.contentWidth\) editor\.setScrollLeft\(0\)/);
  });
});

describe("panel selection per project", () => {
  const a = { root: "p1", file: "src/a.ts", entry: "e1" };
  test("the same project keeps its file and entry", () => {
    expect(selectionFor(a, "p1")).toBe(a);
  });
  test("another project starts with no file and no entry, so a remounted panel never opens the old file", () => {
    expect(selectionFor(a, "p2")).toEqual({ root: "p2", file: null, entry: null });
    expect(selectionFor(selectionFor(a, "p2"), "p1")).toEqual({ root: "p1", file: null, entry: null });
  });
});

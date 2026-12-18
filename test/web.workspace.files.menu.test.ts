import { describe, expect, test } from "bun:test";
import { menuItemsFor, shortcut, type MenuContext } from "../src/web/components/workspace.tree.menu.tsx";
import { absolutePathOf, browserTypeOf, copyTargets, hostActionsAvailable, nameProblem, relativePathOf, targetDirOf } from "../src/web/lib/workspace.files.menu.ts";
import type { TreeItem } from "../src/web/lib/workspace.files.ts";

const item = (path: string, kind: TreeItem["kind"] = "file"): TreeItem => ({ name: path.split("/").pop()!, path, kind, size: kind === "file" ? 1 : null, mtime: null });
const noop = () => undefined;
const ctx = (over: Partial<MenuContext> = {}): MenuContext => ({
  item: item("src/a.ts"), root: "/home/me/p", local: true, mac: true, expanded: false, canPaste: false, copyText: noop,
  open: noop, toggle: noop, openInBrowser: noop, create: noop, copy: noop, paste: noop, duplicate: noop, hostOpen: noop, mention: noop, download: noop, info: noop, rename: noop, remove: noop, ...over,
});
const ids = (c: MenuContext) => menuItemsFor(c).map((i) => i.id);

describe("target folder", () => {
  test("a folder is its own target, a file's target is its parent, nothing selected is the project folder", () => {
    expect(targetDirOf(item("src", "dir"))).toBe("src");
    expect(targetDirOf(item("src/a.ts"))).toBe("src");
    expect(targetDirOf(item("a.ts"))).toBe("");
    expect(targetDirOf(undefined)).toBe("");
  });

  test("the menu's New and Paste send the right folder for a file and for a folder", () => {
    const sent: string[] = [];
    const run = (c: MenuContext, id: string) => menuItemsFor(c).find((i) => i.id === id)!.onSelect();
    const on = (it: TreeItem) => ctx({ item: it, canPaste: true, create: (k, d) => sent.push(`${k}:${d}`), paste: (d) => sent.push(`paste:${d}`) });
    run(on(item("src/a.ts")), "new-file");
    run(on(item("src/a.ts")), "paste");
    run(on(item("src/ui", "dir")), "new-folder");
    run(on(item("src/ui", "dir")), "paste");
    expect(sent).toEqual(["file:src", "paste:src", "folder:src/ui", "paste:src/ui"]);
  });
});

describe("paths", () => {
  test("relative is the tree path, absolute is under the project folder", () => {
    expect(relativePathOf(item("src/a.ts"))).toBe("src/a.ts");
    expect(absolutePathOf("/home/me/p", "src/a.ts")).toBe("/home/me/p/src/a.ts");
    expect(absolutePathOf("/home/me/p/", "a.ts")).toBe("/home/me/p/a.ts");
    expect(absolutePathOf("C:\\code\\p", "src/a.ts")).toBe("C:\\code\\p\\src\\a.ts");
  });

  test("the menu copies exactly those two texts", () => {
    const copied: string[] = [];
    const c = ctx({ copyText: (t) => copied.push(t) });
    for (const id of ["copy-path", "copy-rel"]) menuItemsFor(c).find((i) => i.id === id)!.onSelect();
    expect(copied).toEqual(["/home/me/p/src/a.ts", "src/a.ts"]);
    expect(shortcut(true, "C", { alt: true, shift: true })).toBe("⌘⌥⇧C");
    expect(shortcut(false, "C", { alt: true })).toBe("Ctrl+Alt+C");
  });
});

describe("names and copies", () => {
  test("a typed name is checked before a request", () => {
    expect(nameProblem("ok.ts")).toBeNull();
    for (const bad of ["", "  ", "a/b", "a\\b", ".", "..", ".git", ".GIT", "a\0b", "x".repeat(256)]) expect(nameProblem(bad)).not.toBeNull();
  });

  test("Copy acts on the whole selection only when the row is in it", () => {
    const [a, b, c] = [item("a"), item("b"), item("c")];
    expect(copyTargets(a, [a, b]).map((i) => i.path)).toEqual(["a", "b"]);
    expect(copyTargets(c, [a, b]).map((i) => i.path)).toEqual(["c"]);
    expect(copyTargets(a, [a]).map((i) => i.path)).toEqual(["a"]);
  });

  test("Paste is disabled with an empty clipboard", () => {
    expect(menuItemsFor(ctx()).find((i) => i.id === "paste")!.disabled).toBeDefined();
    expect(menuItemsFor(ctx({ canPaste: true })).find((i) => i.id === "paste")!.disabled).toBeUndefined();
  });
});

describe("viewing and this-computer entries", () => {
  test("images and PDF open in a tab; html, svg and code do not", () => {
    expect(browserTypeOf("a.PNG")).toBe("image");
    expect(browserTypeOf("doc.pdf")).toBe("pdf");
    for (const n of ["x.html", "x.svg", "x.ts"]) expect(browserTypeOf(n)).toBeNull();
    expect(ids(ctx({ item: item("pic.png") }))).toContain("browser");
    expect(ids(ctx())).not.toContain("browser");
  });

  test("Reveal and Open in default app show only on this computer; a folder gets Reveal only", () => {
    expect(ids(ctx({ local: true }))).toEqual(expect.arrayContaining(["reveal", "open-default"]));
    expect(ids(ctx({ local: true, item: item("src", "dir") }))).toContain("reveal");
    expect(ids(ctx({ local: true, item: item("src", "dir") }))).not.toContain("open-default");
    for (const local of [false, null]) {
      expect(hostActionsAvailable(local)).toBe(false);
      expect(ids(ctx({ local }))).not.toEqual(expect.arrayContaining(["reveal"]));
      expect(ids(ctx({ local })).filter((i) => i === "reveal" || i === "open-default")).toEqual([]);
    }
  });

  test("the old entries and their shortcuts stay", () => {
    expect(ids(ctx())).toEqual(expect.arrayContaining(["open", "mention", "download", "info", "rename", "delete"]));
    const byId = Object.fromEntries(menuItemsFor(ctx()).map((i) => [i.id, i]));
    expect([byId.rename!.hint, byId.delete!.hint, byId.delete!.danger]).toEqual(["F2", "Del", true]);
  });
});

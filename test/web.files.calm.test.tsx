import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { InfoFacts } from "../src/web/components/files.info.panel.tsx";
import { ContextMenu } from "../src/web/components/workspace.context.menu.tsx";
import { menuItemsFor, type MenuContext } from "../src/web/components/workspace.tree.menu.tsx";
import type { FileInfo } from "../src/web/lib/files.info.ts";
import { bringBack, deletedText, keepCopies, type UndoIo } from "../src/web/lib/files.undo.ts";
import { FILE_MAX_BYTES } from "../src/web/lib/workspace.attach.ts";
import type { TreeItem } from "../src/web/lib/workspace.files.ts";

const noop = () => undefined;
const item = (path: string, kind: TreeItem["kind"] = "file", size: number | null = 3): TreeItem => ({ name: path.split("/").pop()!, path, kind, size, mtime: null });

describe("F3: a deleted file comes back with Undo", () => {
  const read = async (_: string, path: string) => new Blob([`was ${path}`]);
  test("files are deleted at once, with a copy to bring back", async () => {
    const copies = await keepCopies("r", [item("a.md"), item("b/c.md")], { read });
    expect(await copies!.get("b/c.md")!.text()).toBe("was b/c.md");
  });
  test("what cannot be promised back asks first: a folder, too much to hold, a file that cannot be read", async () => {
    expect(await keepCopies("r", [item("a.md"), item("src", "dir", null)], { read })).toBeNull();
    expect(await keepCopies("r", [item("big.bin", "file", FILE_MAX_BYTES + 1)], { read })).toBeNull();
    expect(await keepCopies("r", [item("a.md")], { read: async () => { throw new Error("no"); } })).toBeNull();
  });

  const io = (over: Partial<UndoIo> = {}) => {
    const calls: string[] = [];
    const entry = (id: string, path: string, status = "deleted") => ({ id, kind: "manual", state: "done", files: [{ path, status }] });
    const fake = {
      read,
      list: async () => ({ available: true, entries: [entry("e3", "other.md"), entry("e2", "a.md"), entry("e1", "a.md", "modified")], next: null }),
      undo: async (_: string, b: { entryId: string; path?: string }) => { calls.push(`undo ${b.entryId} ${b.path}`); return { undone: [b.path], conflicts: [], entry: null }; },
      write: async (_: string, i: TreeItem, c: Blob) => { calls.push(`write ${i.path} ${await c.text()}`); },
      ...over,
    } as unknown as UndoIo;
    return { calls, fake };
  };
  const copies = new Map([["a.md", new Blob(["text"])]]);
  test("the Undo history does it: the newest entry that deleted this file, and only this file", async () => {
    const { calls, fake } = io();
    await bringBack("r", item("a.md"), copies, fake);
    expect(calls).toEqual(["undo e2 a.md"]);
  });
  test("a file the history does not hold, or a service that is off, comes back from the copy", async () => {
    for (const list of [async () => ({ available: true, entries: [], next: null }), async () => { throw new Error("off"); }, async () => ({ available: false, reason: "git-missing", guidance: "" })]) {
      const { calls, fake } = io({ list: list as never });
      await bringBack("r", item("a.md"), copies, fake);
      expect(calls).toEqual(["write a.md text"]);
    }
    const refused = io({ undo: (async () => ({ undone: [], conflicts: ["a.md"], entry: null })) as never });
    await bringBack("r", item("a.md"), copies, refused.fake);
    expect(refused.calls).toEqual(["write a.md text"]);
  });
  test("the notice names it", () => {
    expect([deletedText([item("x/new.md")]), deletedText([item("a"), item("b")])]).toEqual(["new.md deleted", "2 items deleted"]);
  });
});

test("F17: size and date come first, permissions and octal sit under Advanced", () => {
  const info: FileInfo = { path: "a.md", name: "a.md", type: "file", size: 2048, mode: 0o644, rwx: "rw-r--r--", octal: "644", uid: 1, gid: 1, owner: "me", group: "staff", created: "2026-12-01T00:00:00Z", modified: "2026-12-02T00:00:00Z", accessed: "2026-12-03T00:00:00Z", mime: "text/markdown", target: null, git: "clean", lastCommit: null, items: null, canChmod: true };
  const render = (i: FileInfo) => renderToStaticMarkup(<InfoFacts info={i} root="r" onCopyPath={noop} onChanged={noop} />);
  const html = render(info);
  expect(html).not.toContain("Last changed by");
  expect(render({ ...info, lastCommit: { author: "Ana", at: "2026-12-01T10:00:00Z" } }).split("<details")[0]).toMatch(/Last changed by Ana, [^<]*2026/);
  const [first, advanced] = html.split("<details");
  expect([...first!.matchAll(/<dt[^>]*>([^<]+)/g)].map((m) => m[1])).toEqual(["Size", "Changed", "Kind", "Git", "Path"]);
  expect(first).not.toMatch(/644|Octal|rw-|staff/);
  expect(advanced).toContain("Advanced");
  expect(advanced).toContain("rw-r--r-- · 644");
  expect(advanced).toContain("Octal");
  expect(html).not.toContain("<details open");
});

describe("F18: a right click offers about six choices", () => {
  const ctx = (over: Partial<MenuContext> = {}): MenuContext => ({
    item: item("src/a.md"), root: "/p", local: true, mac: true, expanded: false, canPaste: true, copyText: noop, open: noop, toggle: noop, openInBrowser: noop, create: noop, copy: noop, paste: noop,
    duplicate: noop, hostOpen: noop, mention: noop, download: noop, info: noop, rename: noop, remove: noop, ...over,
  });
  const first = (c: MenuContext) => menuItemsFor(c).filter((i) => !i.more).map((i) => i.label);
  test("the usual ones first, the rest under More, nothing lost", () => {
    expect(first(ctx())).toEqual(["Open", "Mention in chat", "Download", "Copy", "Rename", "Delete"]);
    expect(first(ctx({ item: item("src", "dir") }))).toEqual(["Expand", "New File", "New Folder", "Mention in chat", "Rename", "Delete"]);
    expect(menuItemsFor(ctx())).toHaveLength(15);
  });
  test("the menu draws More in place of them", () => {
    const html = renderToStaticMarkup(<ContextMenu at={{ x: 1, y: 1 }} label="Actions" items={menuItemsFor(ctx())} onClose={noop} />);
    expect(html.match(/role="menuitem"/g)).toHaveLength(7);
    expect(html).toContain(">More<");
    expect(html).not.toContain("Copy Relative Path");
  });
});

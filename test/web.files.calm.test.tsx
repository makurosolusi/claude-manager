import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { InfoFacts } from "../src/web/components/files.info.panel.tsx";
import { ContextMenu } from "../src/web/components/workspace.context.menu.tsx";
import { menuItemsFor, type MenuContext } from "../src/web/components/workspace.tree.menu.tsx";
import type { FileInfo } from "../src/web/lib/files.info.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { bringBack, deletedText, keepCopies, waitingNote, type UndoIo } from "../src/web/lib/files.undo.ts";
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
  test("Undo while the link is down says so in the tree's note; the file arrives when the link is back and the note goes", async () => {
    const names = ["fetch", "XMLHttpRequest", "document", "window"] as const;
    const real = names.map((n) => Object.getOwnPropertyDescriptor(globalThis, n));
    let sends = 0;
    class Xhr {
      upload = {};
      status = 0;
      responseText = "";
      onload = noop;
      onerror = noop;
      open = noop;
      setRequestHeader = noop;
      abort = noop;
      send() {
        queueMicrotask(() => {
          if (++sends === 1) return this.onerror();
          this.status = 201;
          this.responseText = JSON.stringify({ path: "a.md" });
          this.onload();
        });
      }
    }
    const events = { addEventListener: noop, removeEventListener: noop };
    const fakes = [
      async (url: string) => { if (url === "/api/session") return new Response(JSON.stringify({ token: "t" })); throw new Error("link down"); },
      Xhr, { ...events, visibilityState: "visible" }, events,
    ];
    names.forEach((n, i) => Object.defineProperty(globalThis, n, { configurable: true, writable: true, value: fakes[i] }));
    try {
      let note: string | null = null;
      const seen: (string | null)[] = [];
      await bringBack("r", item("a.md"), copies, undefined, (waiting) => { seen.push((note = waitingNote(note, "a.md", waiting))); });
      expect(seen).toEqual(["Connection lost. a.md will be put back when it returns.", null]);
      expect(sends).toBe(2);
    } finally {
      names.forEach((n, i) => { if (real[i]) Object.defineProperty(globalThis, n, real[i]); else delete (globalThis as Record<string, unknown>)[n]; });
      resetSession();
    }
  });
  test("a note that came up meanwhile stays when the wait ends, and the sentence has its Indonesian form", () => {
    expect(waitingNote("Something else.", "a.md", false)).toBe("Something else.");
    expect(waitingNote(null, "a.md", false)).toBeNull();
    setCurrentLang("id");
    try {
      expect(waitingNote(null, "a.md", true)).toBe("Koneksi putus. a.md dikembalikan begitu koneksi kembali.");
    } finally {
      setCurrentLang("en");
    }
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

describe("a right click offers every action directly", () => {
  const ctx = (over: Partial<MenuContext> = {}): MenuContext => ({
    item: item("src/a.md"), root: "/p", local: true, mac: true, expanded: false, canPaste: true, copyText: noop, open: noop, toggle: noop, openInBrowser: noop, create: noop, copy: noop, paste: noop,
    duplicate: noop, hostOpen: noop, mention: noop, download: noop, info: noop, rename: noop, remove: noop, ...over,
  });
  test("no action waits under More, for a file or a folder", () => {
    expect(menuItemsFor(ctx()).filter((i) => i.more)).toEqual([]);
    expect(menuItemsFor(ctx({ item: item("src", "dir") })).filter((i) => i.more)).toEqual([]);
    expect(menuItemsFor(ctx())).toHaveLength(15);
  });
  test("the menu draws all of them", () => {
    const html = renderToStaticMarkup(<ContextMenu at={{ x: 1, y: 1 }} label="Actions" items={menuItemsFor(ctx())} onClose={noop} />);
    expect(html.match(/role="menuitem"/g)).toHaveLength(15);
    expect(html).not.toContain(">More<");
    expect(html).toContain("Copy Relative Path");
  });
});

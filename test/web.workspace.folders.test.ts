import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { whyFailed } from "../src/web/lib/workspace.files.ts";
import { browseFolders, createProject, crumbs, DEFAULT_PARENT, isOpenFolderKey, moveIndex, nameProblem, openPath, readLastParent, rememberParent, tildePath } from "../src/web/lib/workspace.folders.ts";

const HOME = "/Users/me"; // test-only
const noop = () => {};
const TOKEN = "tok-1"; // test-only

describe("folder browser helpers", () => {
  test("tildePath writes home as ~ and leaves other paths", () => {
    expect(tildePath(HOME, HOME)).toBe("~");
    expect(tildePath(`${HOME}/Documents/app`, HOME)).toBe("~/Documents/app");
    expect(tildePath("/Users/meme/x", HOME)).toBe("/Users/meme/x");
    expect(tildePath("/opt/x", HOME)).toBe("/opt/x");
  });

  test("crumbs start at Home inside it, at / outside it", () => {
    expect(crumbs(`${HOME}/Documents/app`, HOME)).toEqual([
      { name: "Home", path: HOME }, { name: "Documents", path: `${HOME}/Documents` }, { name: "app", path: `${HOME}/Documents/app` },
    ]);
    expect(crumbs("/Volumes/Disk", HOME)).toEqual([{ name: "/", path: "/" }, { name: "Volumes", path: "/Volumes" }, { name: "Disk", path: "/Volumes/Disk" }]);
    expect(crumbs("/", HOME)).toEqual([{ name: "/", path: "/" }]);
  });

  test("moveIndex clamps arrows, Home/End and pages; other keys and empty lists give null", () => {
    expect(moveIndex(-1, "ArrowDown", 3)).toBe(0);
    expect(moveIndex(2, "ArrowDown", 3)).toBe(2);
    expect(moveIndex(0, "ArrowUp", 3)).toBe(0);
    expect(moveIndex(1, "End", 3)).toBe(2);
    expect(moveIndex(2, "Home", 3)).toBe(0);
    expect(moveIndex(0, "PageDown", 30)).toBe(10);
    expect(moveIndex(0, "a", 3)).toBeNull();
    expect(moveIndex(0, "ArrowDown", 0)).toBeNull();
  });

  test("the name rules the page shows match the server's", () => {
    expect(nameProblem("")).toBe("Enter a name");
    expect(nameProblem("a/b")).toContain("/");
    expect(nameProblem(".x")).toContain("dot");
    expect(nameProblem("ok")).toBeNull();
  });

  test("the last parent is remembered, with ~/Documents as the default and storage failures ignored", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(readLastParent(store)).toBe(DEFAULT_PARENT);
    rememberParent("~/code", store);
    expect(readLastParent(store)).toBe("~/code");
    expect(readLastParent({ getItem: () => { throw new Error("denied"); } })).toBe(DEFAULT_PARENT);
    expect(() => rememberParent("~/x", { setItem: () => { throw new Error("quota"); } })).not.toThrow();
  });
});

describe("folder calls", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const capture = (reply: unknown = {}) => {
    const calls: { url: string; method: string; body: string | null; token: string | null }[] = [];
    resetSession();
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      if (url === "/api/session") return Response.json({ write: true, token: TOKEN });
      calls.push({ url, method: init.method ?? "GET", body: (init.body as string) ?? null, token: new Headers(init.headers).get("x-cm-token") });
      return Response.json(reply);
    }) as typeof fetch;
    return calls;
  };

  test("browse, open and create send the token and the expected bodies", async () => {
    const calls = capture({ openedAt: "x" });
    await browseFolders("~/Documents", true);
    await browseFolders("", false);
    await openPath("/p/app");
    await createProject("~/code", "new", true);
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["GET", "/api/workspace/browse?path=%7E%2FDocuments&hidden=1", null],
      ["GET", "/api/workspace/browse?", null],
      ["POST", "/api/workspace/open", JSON.stringify({ path: "/p/app" })],
      ["POST", "/api/workspace/create", JSON.stringify({ parent: "~/code", name: "new", git: true })],
    ]);
    expect(calls.every((c) => c.token === TOKEN)).toBe(true);
  });

  test("privacy mode: the dialog shows the server's plain message", async () => {
    resetSession();
    globalThis.fetch = (async (url: string) => url === "/api/session"
      ? Response.json({ write: true, token: TOKEN })
      : Response.json({ error: "Turn off privacy mode to open or create folders", code: "privacy" }, { status: 403 })) as typeof fetch;
    const err = await browseFolders("", false).catch((e: unknown) => e);
    expect(whyFailed(err)).toBe("Turn off privacy mode to open or create folders");
    expect((err as { code?: string }).code).toBe("privacy");
  });
});

describe("rail entry points", () => {
  const rail = (onFolder?: () => void) => renderToStaticMarkup(createElement(WorkspaceRail, {
    roots: [], root: undefined, chatId: undefined, recents: { live: [], past: [], loaded: true, more: false, loadMore: noop, titles: {}, reload: noop } as never, onNavigate: noop, onFolder,
  }));
  test("Open folder… and New project… show in the picker when writable, not in a read-only dashboard", () => {
    expect(rail(noop)).toContain("Open folder…");
    expect(rail(noop)).toContain("New project…");
    expect(rail()).not.toContain("New project…");
  });
});

describe("Cmd+O", () => {
  const k = (o: Partial<KeyboardEvent> = {}) => ({ key: "o", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...o });
  test("opens the dialog only outside text fields and while no dialog is open", () => {
    expect(isOpenFolderKey(k(), { tagName: "DIV" }, false)).toBe(true);
    expect(isOpenFolderKey(k({ metaKey: false, ctrlKey: true }), null, false)).toBe(true);
    expect(isOpenFolderKey(k(), { tagName: "DIV" }, true)).toBe(false);
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) expect(isOpenFolderKey(k(), { tagName }, false)).toBe(false);
    expect(isOpenFolderKey(k(), { tagName: "DIV", isContentEditable: true }, false)).toBe(false);
    expect(isOpenFolderKey(k({ shiftKey: true }), null, false)).toBe(false); // ⌘⇧O is New chat
    expect(isOpenFolderKey(k({ metaKey: false }), null, false)).toBe(false);
  });
});

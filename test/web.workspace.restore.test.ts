import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Sidebar } from "../src/web/components/shell.sidebar.tsx";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";import { lastChatKey, LAST_ROOT_KEY, pickRoot, readLastChat, readLastRoot, rememberChat, rememberRoot, rootOfChat, workspaceNavHref } from "../src/web/lib/workspace.restore.ts";

// test-only fixtures
const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const roots = [{ id: "zoomin" }, { id: "nguirim" }];
const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => { throw new Error("denied"); } };

describe("pickRoot precedence", () => {
  test("a deep link wins over the last used", () => expect(pickRoot(roots, "zoomin", "nguirim")?.id).toBe("zoomin"));
  test("no link: the last used wins over the first", () => expect(pickRoot(roots, null, "nguirim")?.id).toBe("nguirim"));
  test("nothing remembered: the first", () => expect(pickRoot(roots, null, undefined)?.id).toBe("zoomin"));
  test("a removed last project falls back to the first", () => expect(pickRoot(roots, null, "gone")?.id).toBe("zoomin"));
  test("a removed linked project falls back to the last used", () => expect(pickRoot(roots, "gone", "nguirim")?.id).toBe("nguirim"));
  test("roots not loaded yet or empty: none", () => { expect(pickRoot(undefined, null, "x")).toBeUndefined(); expect(pickRoot([], null, "x")).toBeUndefined(); });
  test("a privacy-masked id works like any other", () => expect(pickRoot([{ id: "~/a1b2" }, { id: "~/c3d4" }], null, "~/c3d4")?.id).toBe("~/c3d4"));
});

describe("rootOfChat: a link that names only the chat (X21)", () => {
  const listed = [{ id: "/p/toko" }, { id: "/p/cm" }, { id: "/p/cm/wt/x" }];
  const chats = [{ id: "m1", cwd: "/p/cm/src" }, { id: "m2", cwd: "/p/cm/wt/x" }, { id: "m3", cwd: "/p/cm-old" }, { id: "terminal:t1", cwd: null }];
  test("the project that holds the chat's folder, the innermost one", () => {
    expect(rootOfChat(listed, chats, "m1")?.id).toBe("/p/cm");
    expect(rootOfChat(listed, chats, "m2")?.id).toBe("/p/cm/wt/x");
  });
  test("a name that only starts alike, an unknown folder and an unknown chat give none", () => {
    for (const id of ["m3", "terminal:t1", "gone"]) expect(rootOfChat(listed, chats, id)).toBeUndefined();
  });
});

describe("remembering", () => {
  test("project and per-project chat round-trip, a new chat replaces the old", () => {
    const s = store();
    rememberRoot("nguirim", s); rememberChat("nguirim", "m1", s); rememberChat("zoomin", "z1", s);
    expect(readLastRoot(s)).toBe("nguirim");
    expect(readLastChat("nguirim", s)).toBe("m1");
    rememberChat("nguirim", "m2", s);
    expect(readLastChat("nguirim", s)).toBe("m2");
    expect(readLastChat("zoomin", s)).toBe("z1");
  });
  test("null forgets the chat", () => {
    const s = store();
    rememberChat("p", "m1", s); rememberChat("p", null, s);
    expect(readLastChat("p", s)).toBeUndefined();
  });
  test("unavailable storage loses the memory without throwing", () => {
    expect(() => rememberRoot("p", broken)).not.toThrow();
    expect(readLastRoot(broken)).toBeUndefined();
  });
});

describe("sidebar link", () => {
  test("keeps the last project and chat, and other params", () => {
    const s = store();
    rememberRoot("nguirim", s); rememberChat("nguirim", "m1", s);
    expect(workspaceNavHref({ range: "7d" }, s)).toBe("#/workspace?range=7d&root=nguirim&chat=m1");
  });
  test("a masked id is encoded", () => {
    const s = store();
    rememberRoot("~/a b", s);
    expect(workspaceNavHref({}, s)).toBe("#/workspace?root=%7E%2Fa+b");
  });
  test("nothing remembered: bare link", () => expect(workspaceNavHref({}, store())).toBe("#/workspace"));
  test("keys are stable", () => { expect(LAST_ROOT_KEY).toBe("cm-workspace-last-root"); expect(lastChatKey("p")).toBe("cm-workspace-last-chat:p"); });
});

describe("no localStorage at all (server render)", () => {
  const g = globalThis as { localStorage?: unknown };
  test("reads give nothing, writes are no-ops, the sidebar link is bare and the Sidebar renders", () => {
    const had = Object.getOwnPropertyDescriptor(g, "localStorage");
    delete g.localStorage;
    const loc = globalThis as { location?: unknown };
    const hadLoc = Object.getOwnPropertyDescriptor(g, "location");
    if (!loc.location) loc.location ={ protocol: "http:", host: "127.0.0.1:5755", hostname: "127.0.0.1", port: "5755", hash: "" }; // test-only
    try {
      expect(typeof localStorage).toBe("undefined");
      expect(readLastRoot()).toBeUndefined();
      expect(readLastChat("p")).toBeUndefined();
      expect(() => { rememberRoot("p"); rememberChat("p", "c"); }).not.toThrow();
      expect(workspaceNavHref()).toBe("#/workspace");
      const html = renderToStaticMarkup(createElement(Sidebar, { path: "/", range: "30d", rail: false, canToggle: false, onToggle: () => {}, meta: undefined, onSearch: () => {} }));
      expect(html).toContain("#/workspace");
    } finally {
      if (had) Object.defineProperty(g, "localStorage", had);
      if (hadLoc) Object.defineProperty(g, "location", hadLoc);
      else delete loc.location;
      closeManagersSocket();
    }
  });
});

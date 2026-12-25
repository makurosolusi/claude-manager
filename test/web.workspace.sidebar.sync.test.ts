import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { SidebarDoc } from "../src/server/workspace.sidebar.types.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { forgetRoute } from "../src/web/lib/workspace.sidebar.forget.ts";
import { buildSidebar, NO_FILTERS, type ProjectNode } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar, removeProjects, restoreProjects, togglePin } from "../src/web/lib/workspace.sidebar.ops.ts";
import { createSidebarSync } from "../src/web/lib/workspace.sidebar.sync.ts";
import { rootsFailure } from "../src/web/lib/workspace.use.ts";
import type { WorkspaceRoot } from "../src/web/lib/workspace.client.ts";

// The sidebar document's browser copy and save queue against a fake server (mocked fetch): when the project list must be read again.

// A static render in an earlier file leaves the shared socket retrying; here there is no `location` for it.
beforeAll(closeManagersSocket);

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

/** A fake /api/workspace/sidebar: GET, PUT with If-Match, and `beforePut` to let "someone else" change the stored doc first. */
function fakeServer(start: SidebarDoc = emptySidebar()) {
  const s = { doc: start, rev: 1, puts: 0, gets: 0, failPut: false, beforePut: undefined as undefined | (() => void) };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return json({ write: true, token: "t" });
    if (init?.method === "PUT") {
      s.puts++;
      s.beforePut?.(); s.beforePut = undefined;
      if (s.failPut) return json({ error: "disk full" }, 500);
      if ((init.headers as Record<string, string>)["If-Match"] !== String(s.rev)) return json({ error: "stale" }, 412);
      s.doc = JSON.parse(init.body as string) as SidebarDoc; s.rev++;
      return json({ doc: s.doc, etag: String(s.rev) });
    }
    s.gets++;
    return json({ doc: s.doc, etag: String(s.rev) });
  }) as unknown as typeof fetch;
  return s;
}

function harness() {
  const seen: SidebarDoc[] = []; const errors: string[] = []; let removedChanges = 0;
  const sync = createSidebarSync({ onDoc: (d) => seen.push(d), onError: (m) => errors.push(m), onRemovedChange: () => { removedChanges++; } });
  return { sync, seen, errors, last: () => seen[seen.length - 1]!, changes: () => removedChanges };
}
/** Lets the queued saves finish (the queue is a promise chain). */
const settle = () => new Promise((r) => setTimeout(r, 20));

describe("useSidebarDoc core: when the project list must be read again", () => {
  test("a saved removal calls onRemovedChange once and shows the edit before the save returns", async () => {
    const srv = fakeServer(); const h = harness();
    await h.sync.load();
    expect(h.changes()).toBe(0); // the first read is not a change
    h.sync.apply(removeProjects(["/p/api"]));
    expect(h.last().removed).toEqual(["/p/api"]); // at once
    expect(srv.puts).toBe(0);
    await settle();
    expect(srv.doc.removed).toEqual(["/p/api"]);
    expect(h.changes()).toBe(1);
  });

  test("a pin, which leaves the removed list alone, does not", async () => {
    const srv = fakeServer(); const h = harness();
    await h.sync.load();
    h.sync.apply(togglePin("/p/api"));
    await settle();
    expect(srv.doc.pins).toEqual(["/p/api"]);
    expect(h.changes()).toBe(0);
  });

  test("a 412 re-read that finds the removed list moved calls it, and the edit is saved on top", async () => {
    const srv = fakeServer(); const h = harness();
    await h.sync.load();
    srv.beforePut = () => { srv.doc = removeProjects(["/p/web"])(srv.doc); srv.rev++; }; // another window removed /p/web meanwhile
    h.sync.apply(togglePin("/p/api"));
    await settle();
    expect(srv.puts).toBe(2);
    expect(srv.doc.pins).toEqual(["/p/api"]);
    expect(srv.doc.removed).toEqual(["/p/web"]);
    expect(h.changes()).toBe(1);
  });

  test("a failed save reports it and shows what is stored", async () => {
    const srv = fakeServer(); const h = harness();
    await h.sync.load();
    srv.failPut = true;
    h.sync.apply(removeProjects(["/p/api"]));
    await settle();
    expect(h.errors[0]).toContain("Could not save the sidebar change: disk full");
    expect(h.last().removed).toEqual([]);
    expect(h.changes()).toBe(0);
  });

  test("remove X, then Open Folder X: the server unremoves it, and reload() shows X again without asking for another roots read", async () => {
    const srv = fakeServer(); const h = harness();
    await h.sync.load();
    h.sync.apply(removeProjects(["/p/api"]));
    await settle();
    expect(h.changes()).toBe(1);
    srv.doc = restoreProjects(["/p/api"])(srv.doc); srv.rev++; // POST /api/workspace/open on the server (unremoveProject)
    const roots = [{ id: "/p/api", name: "api", path_display: "/p/api", manager: false }] as WorkspaceRoot[];
    const model = (doc: SidebarDoc) => buildSidebar({ roots, doc, managers: [], titleOf: () => "", sort: "manual", filters: NO_FILTERS, query: "", now: 0 });
    expect(model(h.last()).flat).toEqual([]); // the stale copy keeps hiding it
    await h.sync.reload();
    expect(model(h.last()).flat.map((n) => n.root.id)).toEqual(["/p/api"]);
    expect(h.changes()).toBe(1); // the reload's caller just read the roots: no loop
  });

  test("reload() waits for the saves queued before it", async () => {
    const srv = fakeServer(); const h = harness();
    await h.sync.load();
    h.sync.apply(togglePin("/p/api"));
    await h.sync.reload();
    expect(srv.puts).toBe(1);
    expect(h.last().pins).toEqual(["/p/api"]);
  });
});

describe("forgetRoute: the open project is removed", () => {
  const node = (id: string) => ({ root: { id } }) as ProjectNode;
  const shown = [node("/p/api"), node("/p/web")];

  test("the open project moves the page to the next listed one, and Undo's way back keeps the chat", () => {
    expect(forgetRoute(shown, "/p/api", { root: "/p/api", chat: "c1" })).toEqual({ away: "#/workspace?root=%2Fp%2Fweb", back: "#/workspace?root=%2Fp%2Fapi&chat=c1" });
  });

  test("the only project: the bare Workspace", () => {
    expect(forgetRoute([node("/p/api")], "/p/api", { root: "/p/api", chat: undefined })?.away).toBe("#/workspace");
  });

  test("another project open: the page stays", () => {
    expect(forgetRoute(shown, "/p/api", { root: "/p/web", chat: undefined })).toBeNull();
    expect(forgetRoute(shown, "/p/api", { root: undefined, chat: undefined })).toBeNull();
  });
});

describe("rootsFailure: a failed read of the project list", () => {
  const boom = new Error("offline");
  test("with a list already read it is a note, never the page's error", () => {
    expect(rootsFailure([{}], boom)).toEqual({ error: undefined, refreshError: boom });
  });
  test("with nothing to show it is the page's error", () => {
    expect(rootsFailure(undefined, boom)).toEqual({ error: boom, refreshError: undefined });
    expect(rootsFailure(undefined, undefined)).toEqual({ error: undefined, refreshError: undefined });
  });
});

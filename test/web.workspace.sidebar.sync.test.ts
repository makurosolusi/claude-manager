import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { SidebarDoc } from "../src/server/workspace.sidebar.types.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { forgetRoute } from "../src/web/lib/workspace.sidebar.forget.ts";
import { buildSidebar, NO_FILTERS, type ProjectNode } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar, removeProjects, restoreProjects, togglePin } from "../src/web/lib/workspace.sidebar.ops.ts";
import { createSidebarSync, type SidebarClock } from "../src/web/lib/workspace.sidebar.sync.ts";
import { rootsFailure } from "../src/web/lib/workspace.use.ts";
import type { WorkspaceRoot } from "../src/web/lib/workspace.client.ts";

// The sidebar document's browser copy and save queue against a fake server (mocked fetch): when the project list must be read again.

// A static render in an earlier file leaves the shared socket retrying; here there is no `location` for it.
beforeAll(closeManagersSocket);

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

/** A fake /api/workspace/sidebar: GET, PUT with If-Match, and `beforePut` to let "someone else" change the stored doc first. */
function fakeServer(start: SidebarDoc = emptySidebar()) {
  const s = { doc: start, rev: 1, puts: 0, gets: 0, failPut: false, /** -1 = no answer at all, else the status every PUT gets. */ down: 0, /** The next PUT is stored but its reply is lost. */ lose: false, beforePut: undefined as undefined | (() => void) };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return json({ write: true, token: "t" });
    if (init?.method === "PUT") {
      s.puts++;
      if (s.down === -1) throw new TypeError("connection refused");
      if (s.down) return json({ error: "restarting" }, s.down);
      s.beforePut?.(); s.beforePut = undefined;
      if (s.failPut) return json({ error: "disk full" }, 500);
      if ((init.headers as Record<string, string>)["If-Match"] !== String(s.rev)) return json({ error: "stale" }, 412);
      s.doc = JSON.parse(init.body as string) as SidebarDoc; s.rev++;
      if (s.lose) { s.lose = false; throw new TypeError("connection reset"); }
      return json({ doc: s.doc, etag: String(s.rev) });
    }
    s.gets++;
    if (s.down === -1) throw new TypeError("connection refused");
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

/** A hand-driven clock: `advance` fires the due timers in order and lets the queue move after each. */
function fakeClock() {
  let time = 0; let id = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: SidebarClock = {
    now: () => time,
    setTimeout: (run, ms) => { timers.set(++id, { at: time + ms, run }); return id; },
    clearTimeout: (t) => { timers.delete(t as number); },
  };
  const advance = async (ms: number) => {
    const end = time + ms;
    await settle();
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      time = next[1].at;
      next[1].run();
      await settle();
    }
    time = end;
  };
  return { clock, advance, timers };
}

describe("a save the dashboard does not answer", () => {
  async function start() {
    const srv = fakeServer(); const c = fakeClock();
    const seen: SidebarDoc[] = []; const errors: string[] = []; const over: string[] = [];
    const sync = createSidebarSync({ onDoc: (d) => seen.push(d), onError: (m) => errors.push(m), onErrorOver: (m) => over.push(m), clock: c.clock });
    await sync.load();
    return { srv, sync, errors, over, ...c, last: () => seen[seen.length - 1]! };
  }

  for (const [name, down] of [["no answer", -1], ["502", 502], ["503", 503], ["504", 504]] as const) {
    test(`${name} during a restart: the change stays, is saved by itself, and nothing is said`, async () => {
      const h = await start();
      h.srv.down = down;
      h.sync.apply(togglePin("/p/api"));
      await h.advance(1_600);
      expect(h.srv.puts).toBe(3); // at once, after 0.5 s, after 1 s more
      expect(h.last().pins).toEqual(["/p/api"]);
      h.srv.down = 0;
      await h.advance(2_000);
      expect(h.srv.doc.pins).toEqual(["/p/api"]);
      expect(h.errors).toEqual([]);
      expect(h.timers.size).toBe(0);
    });
  }

  test("after 10 s it says it is still trying, and takes that back once saved", async () => {
    const h = await start();
    h.srv.down = -1;
    h.sync.apply(togglePin("/p/api"));
    await h.advance(9_999);
    expect(h.errors).toEqual([]);
    await h.advance(1);
    expect(h.errors).toEqual(["Still trying to save your sidebar change. It stays on screen."]);
    expect(h.over).toEqual([]);
    h.srv.down = 0;
    await h.advance(10_000);
    expect(h.over).toEqual(h.errors);
    expect(h.srv.doc.pins).toEqual(["/p/api"]);
  });

  test("after 2 minutes it fails as before and shows what is stored", async () => {
    const h = await start();
    h.srv.down = -1;
    h.sync.apply(togglePin("/p/api"));
    await h.advance(119_999);
    expect(h.errors).toHaveLength(1);
    expect(h.last().pins).toEqual(["/p/api"]);
    await h.advance(1);
    expect(h.errors[1]).toContain("Could not save the sidebar change: The dashboard did not answer");
    expect(h.over).toEqual([h.errors[0]!]);
    expect(h.last().pins).toEqual([]);
    expect(h.timers.size).toBe(0);
  });

  test("edits made meanwhile stay on screen and are saved in order, once each", async () => {
    const h = await start();
    h.srv.down = -1;
    h.sync.apply(togglePin("/p/api"));
    await h.advance(600);
    h.sync.apply(togglePin("/p/web"));
    expect(h.last().pins).toEqual(["/p/api", "/p/web"]);
    h.srv.down = 0;
    await h.advance(2_000);
    expect(h.srv.doc.pins).toEqual(["/p/api", "/p/web"]);
    expect(h.srv.rev).toBe(3);
    expect(h.last().pins).toEqual(["/p/api", "/p/web"]);
  });

  for (const meanwhile of [false, true]) {
    test(`a stored edit whose reply was lost is not applied again${meanwhile ? ", also when something else changed since" : ""}`, async () => {
      const h = await start();
      h.srv.lose = true;
      h.sync.apply(togglePin("/p/api"));
      await settle();
      if (meanwhile) { h.srv.doc = removeProjects(["/p/web"])(h.srv.doc); h.srv.rev++; }
      const rev = h.srv.rev;
      await h.advance(600);
      expect(h.srv.doc.pins).toEqual(["/p/api"]);
      expect(h.srv.rev).toBe(rev);
      expect(h.last().pins).toEqual(["/p/api"]);
      expect(h.last().removed).toEqual(meanwhile ? ["/p/web"] : []);
      expect(h.errors).toEqual([]);
    });
  }

  test("reload() after a lost reply neither flips the edit nor saves it twice", async () => {
    const h = await start();
    h.srv.lose = true;
    h.sync.apply(togglePin("/p/api"));
    await settle();
    h.srv.doc = removeProjects(["/p/web"])(h.srv.doc); h.srv.rev++;
    await h.sync.reload();
    await h.advance(0);
    expect(h.last().pins).toEqual(["/p/api"]);
    expect(h.srv.doc.pins).toEqual(["/p/api"]);
    expect(h.srv.rev).toBe(3);
  });

  test("reload() and adopt() during the retries read at once and keep the unsaved change on screen", async () => {
    const h = await start();
    h.srv.down = 503;
    h.sync.apply(togglePin("/p/api"));
    await h.sync.reload(); // queued before the first try failed
    h.srv.doc = removeProjects(["/p/web"])(h.srv.doc); h.srv.rev++;
    await h.sync.reload();
    expect(h.last().removed).toEqual(["/p/web"]);
    expect(h.last().pins).toEqual(["/p/api"]);
    h.sync.adopt({ doc: restoreProjects(["/p/web"])(h.srv.doc), etag: "adopted" });
    await settle();
    expect(h.last().removed).toEqual([]);
    expect(h.last().pins).toEqual(["/p/api"]);
    h.srv.down = 0;
    await h.advance(10_000);
    expect(h.srv.doc.pins).toEqual(["/p/api"]);
    expect(h.srv.doc.removed).toEqual(["/p/web"]);
    expect(h.errors).toEqual([]);
  });

  test("coming back online tries at once", async () => {
    const h = await start();
    const win = new EventTarget(); const had = globalThis.window;
    globalThis.window = win as unknown as typeof window;
    try {
      h.srv.down = -1;
      h.sync.apply(togglePin("/p/api"));
      await settle();
      h.srv.down = 0;
      win.dispatchEvent(new Event("online"));
      await settle();
      expect(h.srv.doc.pins).toEqual(["/p/api"]);
    } finally { globalThis.window = had; }
  });

  for (const status of [400, 403]) {
    test(`a ${status} refusal is said at once and not retried`, async () => {
      const h = await start();
      h.srv.down = status;
      h.sync.apply(togglePin("/p/api"));
      await settle();
      expect(h.srv.puts).toBe(1);
      expect(h.errors[0]).toContain("Could not save the sidebar change: restarting");
      expect(h.last().pins).toEqual([]);
      expect(h.timers.size).toBe(0);
    });
  }

  test("a 412 twice is a refusal", async () => {
    const h = await start();
    h.srv.down = 412;
    h.sync.apply(togglePin("/p/api"));
    await settle();
    expect(h.srv.puts).toBe(2);
    expect(h.errors).toHaveLength(1);
    expect(h.timers.size).toBe(0);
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

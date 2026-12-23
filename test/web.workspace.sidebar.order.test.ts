import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { sidebarModule, SIDEBAR_PATH } from "../src/server/workspace.sidebar.api.ts";
import { LIMITS, parseDoc } from "../src/server/workspace.sidebar.store.ts";
import { buildSidebar, chatsUnder, NO_FILTERS, type ModelInput, type SidebarModel } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar, togglePinChat } from "../src/web/lib/workspace.sidebar.ops.ts";
import { chatDropEdit, heldOf, holdOrder, moveChatBy, setChatOrder } from "../src/web/lib/workspace.sidebar.order.ts";
import { holdStep, othersKey, prefActions, TEMP_OPEN } from "../src/web/lib/workspace.sidebar.pane.ts";
import { DEFAULT_PREFS, type SidebarPrefs } from "../src/web/lib/workspace.sidebar.use.ts";
import { BASE, get, PORT, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: one project with three chats created a minute apart (c1 oldest), plus a second project.
const NOW = Date.parse("2026-12-14T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const root = (id: string) => ({ id, name: id.split("/").pop()!, path_display: id });
const mgr = (id: string, cwd: string, created: number, over: Partial<ManagerRow> = {}) =>
  ({ id, cwd, status: "waiting", createdAt: ago(created), lastEventAt: ago(created), ...over }) as ManagerRow;
const BASE_CHATS = [mgr("c1", "/p/atlas", 30), mgr("c2", "/p/atlas", 20), mgr("c3", "/p/atlas", 10), mgr("d1", "/p/blog", 40)];
const input = (over: Partial<ModelInput> = {}): ModelInput => ({
  roots: ["/p/atlas", "/p/blog"].map(root), doc: emptySidebar(), managers: BASE_CHATS, titleOf: (m) => m.id, sort: "manual", filters: NO_FILTERS, query: "", now: NOW, ...over,
});
const chatsOf = (m: SidebarModel, project: string) => m.flat.find((n) => n.root.id === project)!.chats;
const ids = (m: SidebarModel, project = "/p/atlas") => chatsOf(m, project).map((c) => c.id);
const listed = (m: SidebarModel, sort: ModelInput["sort"] = "manual") => chatsUnder(m, "/p/atlas", sort).map((c) => c.id);

/** Five live updates as the 10 s poll and the socket deliver them: statuses flip and the last event moves. */
const UPDATES: ManagerRow[][] = [
  [mgr("c1", "/p/atlas", 30, { status: "working", lastEventAt: ago(0) }), ...BASE_CHATS.slice(1)],
  [BASE_CHATS[0]!, mgr("c2", "/p/atlas", 20, { status: "needs_you", lastEventAt: ago(0) }), ...BASE_CHATS.slice(2)],
  [...BASE_CHATS.slice(0, 2), mgr("c3", "/p/atlas", 10, { workers: 2 }), BASE_CHATS[3]!],
  [mgr("c1", "/p/atlas", 30, { lastEventAt: ago(0) }), mgr("c2", "/p/atlas", 20, { status: "working" }), mgr("c3", "/p/atlas", 10, { status: "needs_you" }), mgr("d1", "/p/blog", 40, { lastEventAt: ago(0), status: "working" })],
  [mgr("c1", "/p/atlas", 30, { status: "needs_you", lastEventAt: ago(0) }), ...BASE_CHATS.slice(1, 3), mgr("d1", "/p/blog", 40, { lastEventAt: ago(1) })],
];

describe("live updates never move rows", () => {
  test("five activity and status changes keep the chat order, the visible rows and the project order", () => {
    const first = buildSidebar(input());
    expect(ids(first)).toEqual(["c3", "c2", "c1"]); // newest created first
    for (const managers of UPDATES) {
      const m = buildSidebar(input({ managers }));
      expect(ids(m)).toEqual(["c3", "c2", "c1"]);
      expect(listed(m)).toEqual(["c3", "c2", "c1"]);
      expect(m.flat.map((n) => n.root.id)).toEqual(["/p/atlas", "/p/blog"]); // unplaced projects by name, not by activity
    }
  });

  test("the same holds with a manual order: activity shows as markers only", () => {
    const doc = setChatOrder("/p/atlas", ["c1", "c3", "c2"])(emptySidebar());
    for (const managers of UPDATES) expect(ids(buildSidebar(input({ doc, managers })))).toEqual(["c1", "c3", "c2"]);
    expect(chatsOf(buildSidebar(input({ doc, managers: UPDATES[1]! })), "/p/atlas").find((c) => c.id === "c2")!.state.state).toBe("waiting");
  });

  test("the chat list holds the project's chats whatever the search and filters hide, then those of folders inside it; its pins first", () => {
    const inner = { roots: ["/p/atlas", "/p/atlas/pkg"].map(root), managers: [...BASE_CHATS, mgr("i1", "/p/atlas/pkg", 5)] };
    expect(listed(buildSidebar(input({ ...inner, query: "zzz" })))).toEqual(["c3", "c2", "c1", "i1"]);
    expect(listed(buildSidebar(input({ ...inner, doc: togglePinChat("i1")(emptySidebar()) })))).toEqual(["i1", "c3", "c2", "c1"]);
    expect(listed(buildSidebar(input({ ...inner, sort: "newest" })), "newest")).toEqual(["i1", "c3", "c2", "c1"]);
    expect(chatsUnder(buildSidebar(input()), undefined, "manual")).toEqual([]);
  });

  test("a held order keeps rows still while the pointer is over the tree; a new chat waits at the end", () => {
    const held = heldOf(buildSidebar(input()));
    const withNew = [...BASE_CHATS, mgr("c4", "/p/atlas", 1)];
    expect(ids(buildSidebar(input({ managers: withNew })))).toEqual(["c4", "c3", "c2", "c1"]);
    const m = holdOrder(buildSidebar(input({ managers: withNew })), held);
    expect(ids(m)).toEqual(["c3", "c2", "c1", "c4"]);
  });
});

describe("newest first", () => {
  test("rows sort by activity; chats that work count as now, so their events do not shuffle them", () => {
    const busy = (a: number, b: number) => [mgr("c1", "/p/atlas", 30, { status: "working", lastEventAt: ago(a) }), mgr("c2", "/p/atlas", 20, { status: "working", lastEventAt: ago(b) }), BASE_CHATS[2]!, BASE_CHATS[3]!];
    for (const managers of [busy(0, 1), busy(1, 0)]) expect(ids(buildSidebar(input({ managers, sort: "newest" })))).toEqual(["c1", "c2", "c3"]);
  });

  test("projects and chats hold still under the pointer, and take their places when it leaves; his own choice shows at once", () => {
    const doc = emptySidebar();
    const later = [...BASE_CHATS.slice(0, 3), mgr("d1", "/p/blog", 40, { lastEventAt: ago(0) })];
    const projects = (m: SidebarModel) => m.flat.map((p) => p.root.name);
    const first = holdStep(null, buildSidebar(input({ sort: "newest" })), doc, true, "newest");
    expect(projects(first.model)).toEqual(["atlas", "blog"]);
    const now = () => buildSidebar(input({ sort: "newest", managers: later }));
    const held = holdStep(first.next, now(), doc, true, "newest");
    expect(projects(held.model)).toEqual(["atlas", "blog"]);
    expect(held.model.groups[0]!.projects).toEqual(held.model.flat);
    expect(projects(holdStep(held.next, now(), doc, false, "newest").model)).toEqual(["blog", "atlas"]);
    expect(projects(holdStep(held.next, buildSidebar(input({ sort: "name" })), doc, true, "name").model)).toEqual(["atlas", "blog"]);
    const pinned = { ...doc, pins: ["/p/blog"] };
    expect(projects(holdStep(first.next, buildSidebar(input({ sort: "newest", doc: pinned })), pinned, true, "newest").model)).toEqual(["blog", "atlas"]);
  });
});

describe("the pane's hold and prefs", () => {
  const withNew = [...BASE_CHATS, mgr("c4", "/p/atlas", 1)];
  test("holdStep keeps the order while holding, lets the owner's own order edit through, and lets go after", () => {
    const doc = emptySidebar();
    const first = holdStep(null, buildSidebar(input({ doc })), doc, false);
    const held = holdStep(first.next, buildSidebar(input({ doc, managers: withNew })), doc, true);
    expect(ids(held.model)).toEqual(["c3", "c2", "c1", "c4"]); // the new chat waits at the end
    const dragged = setChatOrder("/p/atlas", ["c1", "c3", "c2"])(doc);
    expect(ids(holdStep(held.next, buildSidebar(input({ doc: dragged, managers: withNew })), dragged, true).model)).toEqual(["c4", "c1", "c3", "c2"]);
    expect(ids(holdStep(held.next, buildSidebar(input({ doc, managers: withNew })), doc, false).model)).toEqual(["c4", "c3", "c2", "c1"]);
  });

  test("prefActions: fold, Others of a group, the temp group and Manual after a reorder", () => {
    let prefs: SidebarPrefs = { ...DEFAULT_PREFS, sort: "newest" };
    const set = (fn: (p: SidebarPrefs) => SidebarPrefs) => { prefs = fn(prefs); };
    prefActions(prefs, set).onOthers("work", false);
    expect([prefActions(prefs, set).othersOpen("work"), prefActions(prefs, set).othersOpen("")]).toEqual([false, true]);
    prefActions(prefs, set).onFold("work", false);
    expect(prefs.folded).toEqual([othersKey("work"), "work"]);
    prefActions(prefs, set).toggleTemp();
    expect(prefs.folded).toContain(TEMP_OPEN);
    prefActions(prefs, set).toManual();
    expect(prefs.sort).toBe("manual");
    prefActions(prefs, set).onOthers("work", true);
    expect(prefs.folded).not.toContain(othersKey("work"));
  });
});

describe("new chats", () => {
  test("a new chat goes on top once, then stays there through activity on the others", () => {
    const doc = setChatOrder("/p/atlas", ["c1", "c2", "c3"])(emptySidebar());
    const withNew = [...BASE_CHATS, mgr("c4", "/p/atlas", 1)];
    expect(ids(buildSidebar(input({ doc, managers: withNew })))).toEqual(["c4", "c1", "c2", "c3"]);
    for (const update of UPDATES) expect(ids(buildSidebar(input({ doc, managers: [...update, mgr("c4", "/p/atlas", 1)] })))).toEqual(["c4", "c1", "c2", "c3"]);
    expect(ids(buildSidebar(input({ doc, managers: [...BASE_CHATS, mgr("c4", "/p/atlas", 1, { status: "working", lastEventAt: ago(0) })] }))))
      .toEqual(["c4", "c1", "c2", "c3"]);
  });

  test("a pinned chat stays first", () => {
    expect(ids(buildSidebar(input({ doc: togglePinChat("c1")(emptySidebar()) })))).toEqual(["c1", "c3", "c2"]);
  });
});

describe("manual order: drag and keyboard", () => {
  test("a drop places the chat; Alt+Up/Down moves it by one and stops at the ends", () => {
    const order = ["c3", "c2", "c1"];
    const dropped = chatDropEdit("/p/atlas", "c1", { id: "c3", edge: "before" }, order)!(emptySidebar());
    expect(dropped.chatOrder["/p/atlas"]).toEqual(["c1", "c3", "c2"]);
    expect(chatDropEdit("/p/atlas", "c3", { id: "c2", edge: "after" }, order)!(emptySidebar()).chatOrder["/p/atlas"]).toEqual(["c2", "c3", "c1"]);
    expect(chatDropEdit("/p/atlas", "c3", { id: "c3", edge: "after" }, order)).toBeNull();
    expect(chatDropEdit("/p/atlas", "c3", { id: "d1", edge: "after" }, order)).toBeNull(); // another project's chat
    expect(moveChatBy("/p/atlas", "c2", -1, order)(emptySidebar()).chatOrder["/p/atlas"]).toEqual(["c2", "c3", "c1"]);
    expect(moveChatBy("/p/atlas", "c1", 1, order)(emptySidebar()).chatOrder).toEqual({});
    expect(ids(buildSidebar(input({ doc: dropped })))).toEqual(["c1", "c3", "c2"]);
  });

  test("the chat orders stay under the cap, the newest edited project kept", () => {
    let d = emptySidebar();
    for (let n = 0; n <= LIMITS.orderedProjects; n++) d = setChatOrder(`/p/${n}`, ["a"])(d);
    expect(Object.keys(d.chatOrder)).toHaveLength(LIMITS.orderedProjects);
    expect(d.chatOrder["/p/0"]).toBeUndefined();
    expect(d.chatOrder[`/p/${LIMITS.orderedProjects}`]).toEqual(["a"]);
  });
});

describe("the chat order persists", () => {
  const ctx = useTempHome();
  const put = async (body: unknown, etag: string) => {
    const req = new Request(`${BASE}${SIDEBAR_PATH}`, { method: "PUT", body: JSON.stringify(body), headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag } });
    const res = await sidebarModule.write(req, undefined as never, SIDEBAR_PATH, RW, PORT);
    return { status: res.status, body: (await res.json()) as any };
  };
  const read = async () => (await (await get(sidebarModule, undefined as never, SIDEBAR_PATH)).json()) as any;

  test("a dragged order goes through the store and the API (privacy on too) and reads back after a reload", async () => {
    const real = join(ctx.home, "code", "atlas");
    const dragged = chatDropEdit(real, "c1", { id: "c3", edge: "before" }, ["c3", "c2", "c1"])!(emptySidebar());
    const saved = await put(dragged, "none");
    expect(saved.status).toBe(200);
    expect((await read()).doc.chatOrder).toEqual({ [real]: ["c1", "c3", "c2"] });
    setPrivacy(true);
    try {
      const masked = await read();
      expect(JSON.stringify(masked.doc.chatOrder)).not.toContain(ctx.home);
      const again = await put({ ...masked.doc, chatOrder: setChatOrder(Object.keys(masked.doc.chatOrder)[0]!, ["c3", "c1", "c2"])(masked.doc).chatOrder }, masked.etag);
      expect(again.status).toBe(200);
    } finally {
      setPrivacy(false);
    }
    expect((await read()).doc.chatOrder).toEqual({ [real]: ["c3", "c1", "c2"] }); // stored under the real path
  });

  test("the store checks chatOrder: an object of lists of chat ids, capped", () => {
    expect(() => parseDoc({ chatOrder: ["c1"] })).toThrow(/chatOrder must be an object/);
    expect(() => parseDoc({ chatOrder: { "/p": [""] } })).toThrow(/chatOrder of \/p/);
    const many = Array.from({ length: LIMITS.chatsPerProject + 5 }, (_, n) => `c${n}`);
    expect(parseDoc({ chatOrder: { "/p": many } }).chatOrder["/p"]).toHaveLength(LIMITS.chatsPerProject);
    expect(parseDoc({}).chatOrder).toEqual({}); // a document from before chat orders still loads
    const projects = Object.fromEntries(Array.from({ length: LIMITS.orderedProjects + 2 }, (_, n) => [`/p/${n}`, ["c"]]));
    const kept = Object.keys(parseDoc({ chatOrder: projects }).chatOrder);
    expect(kept).toHaveLength(LIMITS.orderedProjects);
    expect(kept[0]).toBe("/p/2"); // the same end as setChatOrder: the most recently edited stay
    expect(kept.at(-1)).toBe(`/p/${LIMITS.orderedProjects + 1}`);
  });
});

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkView } from "../src/board/work.state.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { chatWords, projectWords } from "../src/web/lib/workspace.sidebar.words.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { CHATS_OPEN_KEY } from "../src/web/lib/workspace.chats.panel.ts";
import { ProjectsHeader } from "../src/web/components/workspace.projects.header.tsx";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import type { WorkspaceRoot } from "../src/web/lib/workspace.client.ts";
import { patched } from "../src/web/components/workspace.projects.tsx";
import { buildSidebar, isWorking, NO_FILTERS, stateOfRow, type ModelInput } from "../src/web/lib/workspace.sidebar.model.ts";
import { inSight, neighboursOf } from "../src/web/lib/workspace.sidebar.others.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { parsePrefs } from "../src/web/lib/workspace.sidebar.use.ts";

// The sidebar (IMPROVE/04 D7-D16, T-1146): true states in words, few marks, one way to write time.

// The chats panel starts closed; these read the list inside it.
const g = globalThis as unknown as { localStorage?: unknown };
const savedStorage = g.localStorage;
beforeAll(() => { g.localStorage = { getItem: (k: string) => (k === CHATS_OPEN_KEY ? "open" : null), setItem: () => {} }; });
afterAll(() => { g.localStorage = savedStorage; });

const NOW = Date.now();
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const noop = () => {};
const root = (id: string, over: Partial<WorkspaceRoot> = {}): WorkspaceRoot => ({ id, name: id.split("/").pop()!, path_display: id, ...over });
const view = (state: WorkView["state"], reason: WorkView["reason"], over: Partial<WorkView> = {}): WorkView => ({ state, reason, since: null, workers: 0, asks: 0, ...over });
const mgr = (id: string, cwd: string, over: Partial<ManagerRow> = {}, state?: WorkView): ManagerRow =>
  ({ id, cwd, status: "waiting", exit: null, title: `Chat ${id}`, createdAt: ago(1), lastEventAt: ago(2 / 24), ...(state ? { board: { line: "", step: null, done: 0, total: 0, stalled: false, debt: 0, card: null, state } } : {}), ...over }) as ManagerRow;
const input = (over: Partial<ModelInput> = {}): ModelInput => ({ roots: [root("/p/api"), root("/p/web")], doc: emptySidebar(), managers: [], titleOf: (m) => m.title ?? m.id, sort: "manual", filters: NO_FILTERS, query: "", now: NOW, ...over });
const tree = (i: ModelInput, over: object = {}) => renderToStaticMarkup(createElement(ProjectsTree, {
  model: buildSidebar(i), selected: undefined, chatId: undefined, now: NOW, editable: true, folded: new Set<string>(), onFold: noop, renaming: null, setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop,
  handlers: { onOpen: noop, onMenu: noop }, ...over,
} as never));
const past = (id: string, title: string, days: number) => ({ sessionId: id, title, cwd: null, lastTs: ago(days), agent: "claude", continueOptions: ["resume"], workspace: true }) as never;
const rail = (live: ManagerRow[], old: never[] = [], over: object = {}) => renderToStaticMarkup(createElement(WorkspaceRail, {
  roots: [root("/p/api"), root("/p/web")], root: root("/p/api"), chatId: undefined, onNavigate: noop, onFolder: noop, recents: { live, all: live, past: old, loaded: true, more: false, loadMore: noop }, ...over,
} as never));
const text = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
const rowOf = (html: string, id: string) => { const at = html.indexOf(`data-chat-row="${id}"`); return at < 0 ? "" : html.slice(at, html.indexOf("</li>", at)); };

describe("true states", () => {
  test("the host's own state wins over the raw status; without one the row's facts decide", () => {
    expect(isWorking(mgr("a", "/p/api", { status: "waiting" }, view("working", "shell")))).toBe(true);
    expect(isWorking(mgr("a", "/p/api", { status: "working" }, view("waiting", "approval")))).toBe(false);
    expect(isWorking(mgr("a", "/p/api", { workers: 2 }))).toBe(true);
  });

  test("a project says it in words: how many work, who waits, what failed, what is held by the limit", () => {
    const words = (...states: WorkView[]) => text(tree(input({ managers: states.map((s, n) => mgr(`c${n}`, "/p/api", {}, s)) })));
    expect(words(view("working", "turn"), view("working", "workers"))).toContain("|2 working|");
    expect(words(view("waiting", "question"))).toContain("|Waiting for you|");
    expect(words(view("failed", "crash"))).toContain("|Stopped by an error|");
    expect(words(view("paused", "budget"))).toContain("|Paused: spending limit|");
    expect(words(view("idle", "ready"))).not.toMatch(/working|Waiting|Stopped|Paused/);
  });

  test("a resume ahead says when, with the day when not today; a past one does not", () => {
    const noon = new Date(2026, 4, 10, 12, 0).getTime();
    const at = (day: number, hour: number) => view("paused", "resuming", { until: new Date(2026, 4, day, hour, 20).toISOString() });
    expect(chatWords(at(10, 14), noon)).toBe("Paused: starts again at 14:20");
    expect(projectWords([at(11, 14)], noon)).toBe("Paused: starts again at May 11, 14:20");
    expect(chatWords(at(10, 9), noon)).toBe("Paused: starts again soon");
    setCurrentLang("id");
    try { expect(chatWords(at(10, 14), noon)).toBe("Dijeda: lanjut pukul 14:20"); } finally { setCurrentLang("en"); }
  });

  test("a fresher status frame drops the host's older word, one that changes nothing keeps it", () => {
    const m = mgr("a", "/p/api", {}, view("waiting", "question"));
    expect(stateOfRow(patched(m, { ...m, status: "working" })).state).toBe("working");
    expect(stateOfRow(patched(m, { ...m, lastEventAt: ago(0) })).state).toBe("waiting");
  });

  test("a chat waiting on a filed question rings the bell, though its raw status is idle", () => {
    const m = buildSidebar(input({ managers: [mgr("q", "/p/api", {}, view("waiting", "question", { asks: 1 }))] }));
    expect(m.attention.map((a) => [a.chat, a.kind])).toEqual([["q", "needs"]]);
  });

  test("a project's second line and a worktree's name have their pictures", () => {
    const git = (branch: string | null, dirty = false) => ({ git: { "/p/api": { branch, dirty, main: true, repo: null } } });
    const pictures = (over: Partial<ModelInput>) => [...tree(input({ roots: [root("/p/api")], ...over })).matchAll(/lucide-(git-branch|coins)\b/g)].map((m) => m[1]);
    expect(pictures(git("main"))).toEqual(["git-branch"]);
    // One branch picture on the line, not one more for what is uncommitted.
    expect(pictures(git("main", true))).toEqual(["git-branch"]);
    expect(pictures(git(null, true))).toEqual(["git-branch"]);
    expect(pictures({ cost: { "/p/api": 2 } })).toEqual(["coins"]);
    expect(pictures({})).toEqual([]);
    const linked = { git: { "/p/api": { branch: "main", dirty: false, main: true, repo: null }, "/p/wt": { branch: "fix/x", dirty: false, main: false, repo: "/p/api", merged: true } } };
    const html = tree(input({ roots: [root("/p/api"), root("/p/wt")], ...linked }));
    expect(html).toMatch(/lucide-git-branch[^>]*>(?:(?!<\/svg>).)*<\/svg><span[^>]*>fix\/x</);
    expect(html).toContain("lucide-circle-check");
  });

  test("a chat row says its own state", () => {
    const html = rail([mgr("a", "/p/api", {}, view("failed", "turn-failed")), mgr("b", "/p/api", {}, view("paused", "budget")), mgr("c", "/p/api", {}, view("working", "turn", { asks: 1 }))]);
    expect(text(rowOf(html, "a"))).toContain("Stopped by an error");
    expect(text(rowOf(html, "b"))).toContain("Paused: spending limit");
    expect(text(rowOf(html, "c"))).toContain("Working, has a question");
  });
});

describe("D7 New chat", () => {
  test("is a worded button for the project in view, with its shortcut, with chats or without", () => {
    for (const html of [rail([]), rail([mgr("a", "/p/api")])]) {
      const button = html.slice(html.indexOf("data-new-chat"));
      expect(html).toContain("data-new-chat");
      expect(button.slice(0, 600)).toMatch(/href="#\/workspace\?root=%2Fp%2Fapi"[^>]*aria-keyshortcuts="Meta\+Shift\+O Control\+Shift\+O"/);
      expect(text(button.slice(0, 900))).toContain("New chat");
    }
  });

  test("on a phone its 44 px height leaves 8 px above the search box; a wide screen keeps the line as it was", () => {
    const html = rail([]);
    // The button hangs 14 px below its 16 px line: 10 px here and 12 px over the box make 8.
    expect(html.slice(0, html.indexOf("data-new-chat"))).toMatch(/class="flex items-center gap-2 px-3\.5 pt-3 max-sm:pb-2\.5"(?!.*max-sm:pb-2\.5)/s);
    expect(html.slice(html.indexOf("data-new-chat")).slice(0, 900)).toContain("max-sm:h-11");
  });
});

describe("D8 one chat list", () => {
  test("every chat is in the list once, and not a second time under its project while the chats are folded", () => {
    const html = rail([mgr("a", "/p/api"), mgr("b", "/p/api", {}, view("working", "turn"))], [past("s1", "Old one", 40)]);
    for (const id of ["a", "b", "s1"]) expect(html.split(`data-chat-row="${id}"`).length - 1).toBe(1);
    expect(["a", "b"].map((id) => html.split(`data-tree-id="chat:${id}"`).length - 1)).toEqual([0, 0]);
    expect(tree(input({ managers: [mgr("a", "/p/api")] }))).not.toContain("Chat a");
  });

  test("his pins and his own order hold in the list; terminal sessions are in it; Central is not listed again", () => {
    const doc = { ...emptySidebar(), pinnedChats: ["c"], chatOrder: { "/p/api": ["b", "a", "c"] } };
    const m = buildSidebar(input({ doc, managers: ["a", "b", "c"].map((id) => mgr(id, "/p/api")) }));
    expect(m.flat.find((p) => p.root.id === "/p/api")!.chats.map((c) => c.id)).toEqual(["c", "b", "a"]);
    const html = rail([mgr("a", "/p/api"), mgr("z", "/p/api", { agent: "central", central: true, title: "Central talk" } as never)], [], {
      recents: { live: [], all: [mgr("a", "/p/api"), mgr("z", "/p/api", { agent: "central", central: true, title: "Central talk" } as never)], past: [], loaded: true, more: false, loadMore: noop,
        terminal: [{ sessionId: "t1", title: "In my terminal", cwd: "/p/api", status: "idle", workers: 0, lastTs: ago(1), kind: "session", mainAgent: null }] },
    });
    expect(html).toContain("In my terminal");
    expect(html).not.toContain("Central talk");
  });

  test("a chat's menu still has everything both lists had", () => {
    const row = rowOf(rail([mgr("a", "/p/api"), mgr("b", "/p/api")]), "a");
    for (const label of ["Rename", "Pin", "Mark as unread", "Move up", "Move down", "Select", "Archive", "Delete for good", "Open Work board"]) expect(text(row)).toContain(`|${label}|`);
  });
});

describe("D9 and D10 title first, few marks", () => {
  const named = (state?: WorkView) => mgr("a", "/p/api", { callName: "kambing", animal: "kambing" } as never, state);
  test("the title comes first, then the manager's animal and name", () => {
    const row = rowOf(rail([named()]), "a");
    expect(row.indexOf(">Chat a<")).toBeGreaterThan(-1);
    expect(row.indexOf(">Chat a<")).toBeLessThan(row.search(/>[^<]*Kambing/));
    expect(row).toContain('data-animal="kambing"');
  });

  test("a title that says nothing gives way to the work the chat is on; a name he gave stays", () => {
    const step = { line: "", step: "T-12 Fix the payment page", done: 0, total: 1, stalled: false, debt: 0, card: null };
    expect(rowOf(rail([mgr("a", "/p/api", { title: "lanjut", board: step } as never)]), "a")).toContain(">Fix the payment page<");
    expect(rowOf(rail([mgr("a", "/p/api", { name: "lanjut", board: step } as never)]), "a")).toContain(">lanjut<");
  });

  test("a paused project and chat show the amber pause badge, and no connected dot", () => {
    for (const reason of ["resuming", "budget", "connection"] as const) {
      const html = tree(input({ managers: [mgr("a", "/p/api", {}, view("paused", reason))] }));
      expect(html).toContain('data-mark="paused"');
      expect(html).toContain("lucide-pause");
      expect(html).not.toContain('aria-label="Connected"');
    }
    expect(rowOf(rail([mgr("a", "/p/api", {}, view("paused", "resuming"))]), "a")).toContain('data-mark="paused"');
    // Stopped by him or asleep is no pause to point at.
    for (const reason of ["stopped", "asleep"] as const) expect(tree(input({ managers: [mgr("a", "/p/api", {}, view("paused", reason))] }))).not.toContain('data-mark="paused"');
    // A quiet chat ahead of the paused one does not hide it.
    expect(tree(input({ managers: [mgr("a", "/p/api", {}, view("paused", "asleep")), mgr("b", "/p/api", {}, view("paused", "resuming"))] }))).toContain('data-mark="paused"');
  });

  test("unread chats are a named number, on the project and on its group", () => {
    const doc = { ...emptySidebar(), seen: { a: ago(1), b: ago(1) }, groups: [{ id: "g1", name: "Now", color: "teal" as const, collapsed: true }], member: { "/p/api": "g1" } };
    const i = input({ doc, managers: [mgr("a", "/p/api"), mgr("b", "/p/api")] });
    expect(tree(i, { folded: new Set(["g1"]) })).toContain('aria-label="2 unread chats"');
    expect(tree({ ...i, doc: { ...doc, groups: [], member: {} } })).toContain('aria-label="2 unread chats"');
  });

  test("a busy, waiting or failed project has the state badge on its name line and no dot; a closed group shows each, waiting first, with counts", () => {
    const api = (state: WorkView) => tree(input({ managers: [mgr("a", "/p/api", { lastEventAt: ago(0) }, state)] }));
    expect(api(view("working", "turn"))).toContain('data-motion="work"');
    expect(api(view("waiting", "approval"))).toContain('data-motion="nudge"');
    const failed = api(view("failed", "crash"));
    expect(failed.match(/class="state-badge/g)).toHaveLength(1);
    expect(failed).not.toContain('aria-label="Connected"');
    const doc = { ...emptySidebar(), groups: [{ id: "g1", name: "Now", color: "teal" as const, collapsed: true }], member: { "/p/api": "g1", "/p/web": "g1" } };
    const closed = tree(input({ doc, managers: [mgr("a", "/p/api", {}, view("working", "turn")), mgr("b", "/p/web", {}, view("waiting", "approval"))] }), { folded: new Set(["g1"]) });
    expect([...closed.matchAll(/data-mark="(\w+)"/g)].map((m) => m[1])).toEqual(["waiting", "working"]);
    expect(text(closed)).toMatch(/\|1\|/);
  });

  test("a mark only for working, waiting and failed, and a faint dot on a project with a chat at hand; no plug, no spark on an idle row", () => {
    const idle = rail([named()]);
    expect(idle.match(/aria-label="Connected"/g)).toHaveLength(1);
    for (const gone of ['aria-label="Manager connected"', 'aria-label="Claude chat"', "bg-green-500"]) expect(idle).not.toContain(gone);
    expect(idle).not.toContain("data-mark=");
    for (const [state, mark] of [[view("working", "turn"), "working"], [view("waiting", "approval"), "waiting"], [view("failed", "crash"), "failed"]] as const) expect(rowOf(rail([named(state)]), "a")).toContain(`data-mark="${mark}"`);
  });
});

describe("D11 one way to write time", () => {
  test("projects, open chats and earlier chats all read '2h ago', with the full time on hover", () => {
    const html = rail([mgr("a", "/p/api")], [past("s1", "Old one", 2 / 24)]);
    expect(html.match(/<time [^>]*title="[^"]*\d{1,2}:\d\d[^"]*"[^>]*>2h ago<\/time>/g)).toHaveLength(3); // the project, the open chat in the list, the earlier one
    expect(html).not.toMatch(/>\d+[mhdw]</);
  });
});

describe("D12 newest first", () => {
  test("is a lasting choice; an old value from the earlier live sort still reads as his own order", () => {
    expect(parsePrefs(JSON.stringify({ sort: "newest" })).sort).toBe("newest");
    expect(parsePrefs(JSON.stringify({ sort: "recent" })).sort).toBe("manual");
  });
  test("it sorts projects and chats by activity, and his stored order is untouched and back when he picks it", () => {
    const doc = { ...emptySidebar(), order: ["/p/api", "/p/web"], chatOrder: { "/p/web": ["old", "new"] } };
    const managers = [mgr("old", "/p/web", { lastEventAt: ago(3) }), mgr("new", "/p/web", { lastEventAt: ago(1) })];
    const at = (sort: ModelInput["sort"]) => { const m = buildSidebar(input({ doc, managers, sort, lastActive: { "/p/api": ago(9) } })); return [m.flat.map((p) => p.root.name), m.flat.find((p) => p.root.name === "web")!.chats.map((c) => c.id)]; };
    expect(at("newest" as never)).toEqual([["web", "api"], ["new", "old"]]);
    expect(at("manual")).toEqual([["api", "web"], ["old", "new"]]);
  });
});

describe("D13 rows stay still under the pointer", () => {
  test("nothing in the column appears, leaves or gets a size on hover", () => {
    const html = rail([mgr("a", "/p/api", {}, view("working", "turn"))], [past("s1", "Old one", 40)]);
    expect(html).not.toMatch(/group-hover\/row:(hidden|flex|inline|inline-flex|block|w-|p[xlr]-)/);
  });
});

describe("D14 the top row", () => {
  const header = renderToStaticMarkup(createElement(ProjectsHeader, {
    attention: [], now: NOW, filters: { ...NO_FILTERS, idleDays: 7 }, sort: "manual", groups: [], editable: true, onFilters: noop, onSort: noop, onOpenItem: noop, onNewGroup: noop, onNavigate: noop, onCollapse: noop, onBoard: noop, onFolder: noop,
  } as never));
  test("an icon each for filter, folders, groups and the board, the bell and More, which names them with their state", () => {
    const buttons = [...header.matchAll(/<button([^>]*)>/g)].map((m) => m[1]!).filter((a) => !/role="menuitem"|aria-hidden="true"/.test(a) && /aria-label="(Collapse projects|Needs you|More|Filter|Open folder|New project|Workspace board|New group)/.test(a));
    expect(buttons.map((a) => /aria-label="([^"]*)"/.exec(a)![1])).toEqual(["Collapse projects", "Filter and sort: 1 filter on", "Open folder…", "New project…", "New group", "Workspace board", "Needs you: nothing", "More: 1 filter on"]);
    expect(header).toMatch(/role="toolbar"[^>]*max-sm:hidden/); // a phone has them in More
    for (const name of ["Filter and sort: My order, 1 filter on", "Open folder…", "New project…", "New group", "Workspace board"]) expect(header).toMatch(new RegExp(`role="menuitem"[^>]*aria-label="${name}"|aria-label="${name}"[^>]*role="menuitem"`));
  });
});

describe("D15 projects left alone for long", () => {
  const roots = ["now", "old1", "old2", "pinned", "busy", "waits", "failed", "opened"].map((n) => root(`/p/${n}`, n === "opened" ? { openedAt: ago(1) } : {}));
  const lastActive = Object.fromEntries(roots.map((r) => [r.id, r.name === "now" ? ago(1) : r.name === "opened" ? null : ago(20)]));
  const old = { createdAt: ago(20), lastEventAt: ago(20) };
  const i = input({ roots, lastActive, known: true, doc: { ...emptySidebar(), pins: ["/p/pinned"] }, managers: [mgr("b", "/p/busy", old, view("working", "turn")), mgr("w", "/p/waits", old, view("waiting", "approval")), mgr("f", "/p/failed", old, view("failed", "crash"))] } as never);
  const names = (html: string) => [...html.matchAll(/data-tree-id="\/p\/([^"]+)"/g)].map((m) => m[1]).sort();
  test("stand last under Others with their number, and fold when he wants; pinned, working, waiting, failing and just-opened ones never do", () => {
    expect(names(tree(i))).toContain("old1");
    const html = tree(i, { othersOpen: () => false });
    expect(html).toMatch(/aria-label="Others, 2 projects"[^>]*aria-expanded="false"|aria-expanded="false"[^>]*aria-label="Others, 2 projects"/);
    expect(text(html)).toContain("Others (2)");
    expect(names(html)).toEqual(["busy", "failed", "now", "opened", "pinned", "waits"]);
  });
  test("the strip and ⌘1-9 take the folded ones last; Move up/down steps over rows of the same part only", () => {
    const m = buildSidebar(i);
    const order = (open: boolean) => inSight(m, () => open, undefined).map((p) => p.root.name);
    expect(order(false).slice(-2)).toEqual(["old1", "old2"]);
    expect(order(false)).toHaveLength(roots.length);
    expect(neighboursOf(m, "/p/old1")).toEqual(["/p/old1", "/p/old2"]);
    expect(neighboursOf(m, "/p/now")).not.toContain("/p/old1");
  });
  test("the project in view stays in sight; nothing folds before the activity is known", () => {
    expect(names(tree(input({ ...i, roots: [...roots, root("/p/old3")] }), { selected: "/p/old1", othersOpen: () => false }))).toContain("old1");
    expect(tree({ ...i, known: false } as never)).not.toContain("Others");
  });
});

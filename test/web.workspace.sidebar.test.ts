import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { nameOutcome } from "../src/web/components/workspace.projects.group.tsx";
import { ProjectsStrip } from "../src/web/components/workspace.projects.strip.tsx";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import { placeOf, SIDEBAR_ATTR, sidebarKey } from "../src/web/lib/workspace.sidebar.keys.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import {
  addGroup, deleteGroup, dropEdit, LIMITS, mergeOrder, moveGroupBy, emptySidebar, isUnread, markSeen, markUnread, moveGroup, moveProjectBy, nextColor, placeProject, recolorGroup, renameGroup,
  restoreGroup, setGroup, takeBackGroup, togglePin, togglePinChat,
} from "../src/web/lib/workspace.sidebar.ops.ts";
import { buildSidebar, filterCount, initials, NO_FILTERS, nextNeedsYou, ownerOf, shortAgo, type ModelInput } from "../src/web/lib/workspace.sidebar.model.ts";
import { DEFAULT_PREFS, parsePrefs } from "../src/web/lib/workspace.sidebar.use.ts";

const NOW = Date.parse("2026-12-06T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const root = (id: string) => ({ id, name: id.split("/").pop()!, path_display: id });
const mgr = (id: string, cwd: string, status: string, over: Partial<ManagerRow> = {}) => ({ id, cwd, status, createdAt: ago(60), lastEventAt: ago(5), ...over }) as ManagerRow;
const W = { id: "work", name: "Work", color: "blue" as const };
const P = { id: "play", name: "Play", color: "green" as const };

describe("a new group that never got a name (X24)", () => {
  test("Esc or an empty box counts as no name; Enter on the suggested name keeps it", () => {
    expect(nameOutcome("Work", "New group", false)).toEqual({ name: null, none: true });
    expect(nameOutcome("  ", "New group", true)).toEqual({ name: null, none: true });
    expect(nameOutcome("New group", "New group", true)).toEqual({ name: null, none: false });
    expect(nameOutcome(" Work ", "New group", true)).toEqual({ name: "Work", none: false });
  });
  test("it leaves no group, and its projects go back to the groups they were in", () => {
    const before = addGroup(W, ["/a"])(emptySidebar());
    const made = addGroup(P, ["/a", "/b"])(before);
    expect(made.member).toEqual({ "/a": "play", "/b": "play" });
    expect(takeBackGroup("play", { "/a": "work" })(made)).toEqual(before);
    expect(takeBackGroup("play", { "/a": "gone" })(made).member).toEqual({}); // that group was deleted meanwhile
  });
});

describe("sidebar edits", () => {
  test("group CRUD: add with projects, rename (blank ignored), recolour, delete ungroups, undo restores place and members", () => {
    let d = addGroup(W, ["/a", "/b"])(emptySidebar());
    d = addGroup({ ...P, name: "  Play  " })(d);
    expect(d.groups.map((g) => g.name)).toEqual(["Work", "Play"]);
    expect(d.member).toEqual({ "/a": "work", "/b": "work" });
    expect(renameGroup("work", "   ")(d)).toBe(d);
    d = recolorGroup("work", "red")(renameGroup("work", "Clients")(d));
    expect(d.groups[0]).toEqual({ id: "work", name: "Clients", color: "red" });
    const gone = deleteGroup("work")(d);
    expect(gone.groups.map((g) => g.id)).toEqual(["play"]);
    expect(gone.member).toEqual({});
    const back = restoreGroup(d.groups[0]!, 0, ["/a", "/b"])(gone);
    expect(back.groups.map((g) => g.id)).toEqual(["work", "play"]);
    expect(back.member).toEqual({ "/a": "work", "/b": "work" });
    expect(nextColor(back)).toBe("orange");
  });

  test("reorder groups and move projects between groups; unknown group means Ungrouped", () => {
    let d = addGroup(P)(addGroup(W)(emptySidebar()));
    d = moveGroup("play", 0)(d);
    expect(d.groups.map((g) => g.id)).toEqual(["play", "work"]);
    expect(moveGroup("play", 99)(d).groups.map((g) => g.id)).toEqual(["work", "play"]);
    d = setGroup("/a", "work")(d);
    expect(d.member["/a"]).toBe("work");
    expect(setGroup("/a", "nope")(d).member["/a"]).toBeUndefined();
    expect(setGroup("/a", null)(d).member).toEqual({});
  });

  test("drop places a project before a target, or at the end of the target group; unplaced projects keep their shown order", () => {
    const shown = ["/a", "/b", "/c", "/d"];
    let d = addGroup(W, ["/a", "/b"])(emptySidebar());
    d = placeProject("/d", "work", "/b", shown)(d);
    expect(d.order).toEqual(["/a", "/d", "/b", "/c"]);
    expect(d.member["/d"]).toBe("work");
    d = placeProject("/c", "work", null, d.order)(d);
    expect(d.order).toEqual(["/a", "/d", "/b", "/c"]); // already last of the group
    d = placeProject("/a", null, null, d.order)(d);
    expect(d.member["/a"]).toBeUndefined();
    expect(d.order.at(-1)).toBe("/a");
  });

  test("keyboard moves (Alt+Up/Down) swap with the neighbour and stop at either end", () => {
    const shown = ["/a", "/b", "/c"];
    const d = emptySidebar();
    expect(moveProjectBy("/b", -1, shown, shown)(d).order).toEqual(["/b", "/a", "/c"]);
    expect(moveProjectBy("/b", 1, shown, shown)(d).order).toEqual(["/a", "/c", "/b"]);
    expect(moveProjectBy("/a", -1, shown, shown)(d)).toBe(d);
    expect(moveProjectBy("/c", 1, shown, shown)(d)).toBe(d);
  });

  test("pins toggle; seen never moves back; unread is marked, or a move after the last look; never-seen chats are read", () => {
    let d = togglePinChat("c1")(togglePin("/a")(emptySidebar()));
    expect(d.pins).toEqual(["/a"]);
    expect(togglePin("/a")(d).pins).toEqual([]);
    expect(d.pinnedChats).toEqual(["c1"]);
    d = markSeen("c1", ago(10))(d);
    expect(markSeen("c1", ago(20))(d)).toBe(d);
    expect(isUnread(d, "c1", ago(5))).toBe(true);
    expect(isUnread(d, "c1", ago(15))).toBe(false);
    expect(isUnread(d, "c2", ago(1))).toBe(false);
    expect(isUnread(markUnread("c2")(d), "c2", null)).toBe(true);
  });
});

describe("sidebar model", () => {
  const roots = ["/p/api", "/p/web", "/p/docs", "/p/old", "/p/api-wt"].map(root);
  const input = (over: Partial<ModelInput> = {}): ModelInput => ({
    roots, doc: addGroup(W, ["/p/api", "/p/web"])(emptySidebar()), titleOf: (m) => `chat ${m.id}`, sort: "manual", filters: NO_FILTERS, query: "", now: NOW,
    managers: [mgr("c1", "/p/api/src", "working"), mgr("c2", "/p/web", "needs_you"), mgr("c3", "/p/docs", "waiting", { lastEventAt: ago(3) })],
    git: { "/p/api-wt": { branch: "feat/x", dirty: true, main: false, repo: "/p/api" }, "/p/api": { branch: "main", dirty: false, main: true, repo: null } },
    lastActive: { "/p/old": ago(60 * 24 * 40) }, ...over,
  });

  test("markers per project aggregate to the group: one working, one needing you; worktrees fold under their repo", () => {
    const m = buildSidebar(input());
    const [work, ungrouped] = m.groups;
    expect(work!.group?.name).toBe("Work");
    expect(work!.markers).toEqual({ working: true, needs: true, failed: false, unread: false });
    const api = work!.projects.find((p) => p.root.id === "/p/api")!;
    expect(api.markers.working).toBe(true);
    expect(api.worktrees.map((w) => w.root.id)).toEqual(["/p/api-wt"]);
    expect(work!.projects.find((p) => p.root.id === "/p/web")!.markers.needs).toBe(true);
    expect(ungrouped!.group).toBeNull();
    expect(ungrouped!.projects.map((p) => p.root.id)).not.toContain("/p/api-wt");
    expect(ungrouped!.markers.working).toBe(false);
  });

  test("a group's working marker comes from a worker in a project with no working chat too", () => {
    const m = buildSidebar(input({ managers: [mgr("c9", "/p/docs", "waiting", { workers: 2 })] }));
    expect(m.groups.find((g) => g.group === null)!.markers.working).toBe(true);
  });

  test("attention: needs-you first, then chats that finished while away; it clears when the state resolves", () => {
    const doc = markSeen("c3", ago(10))(input().doc);
    const m = buildSidebar(input({ doc }));
    expect(m.attention.map((a) => [a.chat, a.kind])).toEqual([["c2", "needs"], ["c3", "done"]]);
    const resolved = buildSidebar(input({ doc: markSeen("c3", ago(1))(doc), managers: [mgr("c2", "/p/web", "working"), mgr("c3", "/p/docs", "waiting", { lastEventAt: ago(3) })] }));
    expect(resolved.attention).toEqual([]);
    expect(nextNeedsYou(m.attention, undefined)?.chat).toBe("c2");
    expect(nextNeedsYou(m.attention, "c2")?.chat).toBe("c2"); // wraps
  });

  test("sort modes, pins on top, filters and search", () => {
    const pinned = togglePin("/p/old")(input().doc);
    const names = (i: ModelInput) => buildSidebar(i).flat.map((p) => p.root.name);
    expect(names(input({ sort: "name", doc: pinned }))).toEqual(["api", "web", "old", "docs"]);
    expect(names(input({ filters: { ...NO_FILTERS, status: ["needs"] } }))).toEqual(["web"]);
    expect(names(input({ filters: { ...NO_FILTERS, idleDays: 7 } }))).toEqual(["api", "web", "docs"]);
    expect(names(input({ filters: { ...NO_FILTERS, group: "work" } }))).toEqual(["api", "web"]);
    expect(names(input({ query: "DOC" }))).toEqual(["docs"]);
    expect(names(input({ query: "api-wt" }))).toEqual(["api"]); // a worktree match shows its repo
    expect(buildSidebar(input({ query: "zzz" })).groups).toEqual([]);
    expect(buildSidebar(input({ doc: addGroup(P)(input().doc) })).groups.map((g) => g.group?.id ?? null)).toEqual(["work", "play", null]); // empty group stays as a drop target
    expect(filterCount({ status: ["idle"], group: "x", idleDays: 3 })).toBe(3);
  });

  test("manual order follows the stored order, unplaced projects after by name (never by activity)", () => {
    const doc = { ...input().doc, order: ["/p/web", "/p/api"] };
    expect(buildSidebar(input({ doc })).groups[0]!.projects.map((p) => p.root.name)).toEqual(["web", "api"]);
    expect(buildSidebar(input()).groups[1]!.projects.map((p) => p.root.name)).toEqual(["docs", "old"]);
  });

  test("helpers: deepest owner, short times, initials, prefs parsing", () => {
    expect(ownerOf("/p/api-wt/x", roots)?.id).toBe("/p/api-wt");
    expect(ownerOf("/p/apix", roots)).toBeUndefined();
    expect([shortAgo(ago(0), NOW), shortAgo(ago(5), NOW), shortAgo(ago(240), NOW), shortAgo(ago(2880), NOW), shortAgo(ago(30000), NOW), shortAgo(null, NOW)]).toEqual(["now", "5m", "4h", "2d", "2w", ""]);
    expect(initials("claude-smart-model")).toBe("CS");
    expect(initials("acme")).toBe("AC");
    expect(parsePrefs("{bad")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs(JSON.stringify({ collapsed: true, sort: "name", folded: ["x", 3], filters: { status: ["needs", "bogus"], idleDays: 7 } })))
      .toEqual({ collapsed: true, folded: ["x"], sort: "name", filters: { status: ["needs"], group: null, idleDays: 7 }, lastChat: {}, tidy: null, boardView: "status" });
  });
});

describe("drag and drop", () => {
  const shown = [{ key: "work", projects: ["/a", "/b", "/c"] }, { key: "", projects: ["/d"] }];
  const base = addGroup(P)(addGroup(W, ["/a", "/b", "/c"])(emptySidebar()));
  test("a project dropped between projects lands there and joins that group; onto a header it joins at the end", () => {
    expect(dropEdit({ kind: "project", id: "/d" }, { kind: "project", id: "/b", edge: "before" }, shown)!(base)).toMatchObject({ order: ["/a", "/d", "/b", "/c"], member: { "/d": "work" } });
    expect(dropEdit({ kind: "project", id: "/a" }, { kind: "project", id: "/b", edge: "after" }, shown)!(base).order).toEqual(["/b", "/a", "/c", "/d"]);
    expect(dropEdit({ kind: "project", id: "/a" }, { kind: "group", key: "", edge: null }, shown)!(base).member["/a"]).toBeUndefined();
    expect(dropEdit({ kind: "project", id: "/a" }, { kind: "project", id: "/a", edge: "after" }, shown)).toBeNull();
  });
  test("a group dropped on a header reorders groups; Ungrouped stays last; onto itself is nothing", () => {
    expect(dropEdit({ kind: "group", id: "play" }, { kind: "group", key: "work", edge: "before" }, shown)!(base).groups.map((g) => g.id)).toEqual(["play", "work"]);
    expect(dropEdit({ kind: "group", id: "work" }, { kind: "group", key: "", edge: "before" }, shown)!(base).groups.map((g) => g.id)).toEqual(["play", "work"]);
    expect(dropEdit({ kind: "group", id: "work" }, { kind: "group", key: "work", edge: null }, shown)).toBeNull();
    expect(dropEdit({ kind: "group", id: "work" }, { kind: "project", id: "/a", edge: "before" }, shown)).toBeNull();
  });
});

describe("sidebar rendering and keys", () => {
  test("the tree has ARIA tree semantics, the selected project is current, and markers show on rows and group headers", () => {
    const roots = ["/p/api", "/p/web", "/p/docs"].map(root);
    const model = buildSidebar({
      roots, doc: addGroup(W, ["/p/api", "/p/web"])(emptySidebar()), titleOf: (m) => `chat ${m.id}`, sort: "manual", filters: NO_FILTERS, query: "", now: NOW,
      managers: [mgr("c1", "/p/api", "working", { model: "claude-opus-5-5" }), mgr("c2", "/p/web", "needs_you")],
    });
    const noop = () => {};
    const html = renderToStaticMarkup(createElement(ProjectsTree, {
      model, selected: "/p/api", now: NOW, editable: true, folded: new Set([""]), onFold: noop, renaming: "work", setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop,
      handlers: { onOpen: noop, onMenu: noop },
    }));
    expect(html).toContain('role="tree" aria-label="Projects"');
    expect(html).toMatch(/role="treeitem" aria-level="1" aria-expanded="true" aria-label="Work, 2 projects, waiting for you"/);
    expect(html).toMatch(/aria-level="1" aria-expanded="false" aria-label="Ungrouped, 1 project"/); // folded
    expect(html).toMatch(/aria-label="api, 1 working, \d+ chats? in api, folded"[^>]*aria-current="page"/);
    expect(html).toMatch(/aria-label="web, Waiting for you, \d+ chats? in web, folded"/);
    expect(html).toContain('aria-label="Group name"'); // inline rename
    expect(html).toContain('draggable="true"');
    const strip = renderToStaticMarkup(createElement(ProjectsStrip, { model, projects: model.flat, selected: "/p/web", onOpen: noop, onExpand: noop, onInbox: noop }));
    expect(strip).toContain('aria-label="api, working"');
    expect(strip).toMatch(/aria-label="web, waiting for you" aria-current="page"/);
    expect(strip).toMatch(/aria-label="Needs you: nothing"[^>]*><svg[^>]*lucide-circle-question-mark/); // the one number (useNeeds), not the chats this list counts itself
  });

  test("shortcuts: Cmd/Ctrl+P finds, Cmd+\\ collapses, Alt or Cmd+digit jumps, Alt+N next needs-you; others pass", () => {
    const k = (o: Partial<KeyboardEvent>) => sidebarKey({ key: "", code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...o }, { editable: false, inSidebar: true });
    expect(k({ key: "p", metaKey: true })).toEqual({ kind: "find" });
    expect(k({ key: "P", ctrlKey: true })).toEqual({ kind: "find" });
    expect(k({ key: "|", code: "Backslash", metaKey: true, shiftKey: true })).toEqual({ kind: "collapse" });
    expect(k({ key: "|", code: "Backslash", ctrlKey: true, shiftKey: true })).toEqual({ kind: "collapse" });
    expect(k({ key: "\\", code: "Backslash", metaKey: true })).toBeNull(); // ⌘\ alone is the app sidebar's (shell.routes.ts)
    expect(k({ key: "\\", code: "Backslash", ctrlKey: true })).toBeNull();
    expect(k({ key: "¡", code: "Digit1", altKey: true })).toEqual({ kind: "jump", n: 1 });
    expect(k({ key: "9", code: "Digit9", metaKey: true })).toEqual({ kind: "jump", n: 9 });
    expect(k({ key: "˜", code: "KeyN", altKey: true })).toEqual({ kind: "next-needs" });
    expect(k({ key: "p", metaKey: true, shiftKey: true })).toBeNull();
    expect(k({ key: "1", code: "Digit1" })).toBeNull();
    expect(k({ key: "0", code: "Digit0", altKey: true })).toBeNull();
  });
});

describe("review fixes", () => {
  const base = { key: "", code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false };
  test("Alt shortcuts never take a character typed in a field, outside the sidebar or while composing; Cmd ones still work there", () => {
    const body = {};
    const input = { tagName: "INPUT", closest: () => ({}) };
    const textarea = { tagName: "TEXTAREA", closest: () => null };
    const editable = { tagName: "DIV", isContentEditable: true, closest: () => ({}) };
    const row = { tagName: "LI", closest: (sel: string) => (sel === `[${SIDEBAR_ATTR}]` ? {} : null) };
    const chat = { tagName: "DIV", closest: () => null };
    const altN = { ...base, key: "˜", code: "KeyN", altKey: true };
    const alt1 = { ...base, key: "¡", code: "Digit1", altKey: true };
    expect(placeOf(input, body)).toEqual({ editable: true, inSidebar: true });
    expect(placeOf(body as never, body).inSidebar).toBe(true);
    for (const t of [input, textarea, editable, chat]) {
      expect(sidebarKey(altN, placeOf(t, body))).toBeNull();
      expect(sidebarKey(alt1, placeOf(t, body))).toBeNull();
    }
    expect(sidebarKey(altN, placeOf(row, body))).toEqual({ kind: "next-needs" });
    expect(sidebarKey(alt1, placeOf(body as never, body))).toEqual({ kind: "jump", n: 1 });
    expect(sidebarKey({ ...alt1, isComposing: true }, placeOf(row, body))).toBeNull();
    expect(sidebarKey({ ...base, key: "[", code: "Digit5", altKey: true }, placeOf(textarea, body))).toBeNull(); // German ⌥5 = [
    expect(sidebarKey({ ...base, key: "p", metaKey: true }, placeOf(textarea, body))).toEqual({ kind: "find" });
    expect(sidebarKey({ ...base, key: "1", code: "Digit1", metaKey: true }, placeOf(textarea, body))).toEqual({ kind: "jump", n: 1 });
  });

  test("seen stays at the cap on the page too: marking one more drops the oldest look", () => {
    const seen = Object.fromEntries(Array.from({ length: LIMITS.seen }, (_, i) => [`c${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString()]));
    const d = markSeen("new", "2026-12-06T00:00:00.000Z")({ ...emptySidebar(), seen });
    expect(Object.keys(d.seen)).toHaveLength(LIMITS.seen);
    expect(d.seen.c0).toBeUndefined();
    expect(d.seen.new).toBeDefined();
    expect(Object.keys(markUnread("other")(d).seen)).toHaveLength(LIMITS.seen);
  });

  test("group Alt+Up/Down moves next to the shown neighbour when a filter hides groups in between", () => {
    const X = { id: "x", name: "X", color: "red" as const };
    const d = addGroup(X)(addGroup(P)(addGroup(W)(emptySidebar()))); // work, play, x
    expect(moveGroupBy("work", 1, ["work", "x"])(d).groups.map((g) => g.id)).toEqual(["play", "x", "work"]);
    expect(moveGroupBy("x", -1, ["work", "x"])(d).groups.map((g) => g.id)).toEqual(["x", "work", "play"]);
    expect(moveGroupBy("x", 1, ["work", "x"])(d)).toBe(d);
  });

  test("placing a project while a filter hides others keeps the hidden ones in their places", () => {
    const d = { ...emptySidebar(), order: ["/a", "/h1", "/b", "/h2", "/c"] };
    expect(mergeOrder(d.order, ["/c", "/a", "/b"])).toEqual(["/c", "/h1", "/a", "/h2", "/b"]);
    expect(placeProject("/c", null, "/a", ["/a", "/b", "/c"])(d).order).toEqual(["/c", "/a", "/h1", "/b", "/h2"]);
    expect(moveProjectBy("/b", -1, ["/a", "/b", "/c"], ["/a", "/b", "/c"])(d).order).toEqual(["/b", "/a", "/h1", "/h2", "/c"]);
  });

  test("each role=group sits inside its treeitem; an empty group describes itself with a hint instead of a fake child", () => {
    const roots = ["/p/api", "/p/web", "/p/api-wt"].map(root);
    const model = buildSidebar({
      roots, doc: addGroup(P)(addGroup(W, ["/p/api"])(emptySidebar())), titleOf: (m) => `chat ${m.id}`, sort: "manual", filters: NO_FILTERS, query: "", now: NOW,
      git: { "/p/api-wt": { branch: "feat/x", dirty: false, main: false, repo: "/p/api" } },
      managers: [mgr("c1", "/p/api", "working")],
    });
    const noop = () => {};
    const html = renderToStaticMarkup(createElement(ProjectsTree, {
      model, selected: undefined, now: NOW, editable: true, folded: new Set<string>(), onFold: noop, renaming: null, setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop,
      handlers: { onOpen: noop, onMenu: noop },
    }));
    expect(html).not.toContain('role="none"');
    expect(html).toMatch(/<li role="treeitem" aria-level="1"[^>]*aria-label="Work[^>]*><div[^]*?<ul role="group"[^]*?<li role="treeitem" aria-level="2"[^>]*aria-label="api, 1 working, \d+ chats? in api, folded"[^>]*><div[^]*?<ul role="group"[^]*?aria-level="3"/);
    expect(html).toMatch(/aria-label="Play, 0 projects" aria-describedby="group:play-hint"/);
    expect(html).toContain('<p id="group:play-hint"');
  });
});

import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SidebarMenus } from "../src/web/components/workspace.projects.menus.tsx";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { actionFailure, deleteBlock, deleteChats, deletedText, deleteSummary, type TrashCheck } from "../src/web/lib/workspace.chats.clean.ts";
import { ChatActionError } from "../src/web/lib/workspace.recents.ts";
import { claimPicks } from "../src/web/lib/workspace.chats.use.ts";
import { buildSidebar, isAgentWorktree, NO_FILTERS, OLD_WORKTREE_DAYS, splitWorktrees } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar, hideRows, showRows } from "../src/web/lib/workspace.sidebar.ops.ts";

const NOW = Date.parse("2026-12-06T12:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const root = (id: string) => ({ id, name: id.split("/").pop()!, path_display: id });
const mgr = (id: string, cwd: string, status: string, over: Partial<ManagerRow> = {}) => ({ id, cwd, status, createdAt: ago(30), lastEventAt: ago(0.01), ...over }) as ManagerRow;
const noop = () => {};

describe("old agent worktrees fold into one row", () => {
  const wts = ["old1", "old2", "fresh", "human", "busy"].map((n) => `/p/api-${n}`);
  const chip = (branch: string, repo = "/p/api") => ({ branch, dirty: false, main: false, repo });
  const input = (hidden: string[] = []) => ({
    roots: ["/p/api", ...wts].map(root), doc: { ...emptySidebar(), hidden }, titleOf: (m: ManagerRow) => `chat ${m.id}`, sort: "manual" as const, filters: NO_FILTERS, query: "", now: NOW,
    managers: [mgr("w1", "/p/api-busy", "working")],
    git: {
      "/p/api": { branch: "main", dirty: false, main: true, repo: null }, "/p/api-old1": chip("central/ag-1a2b3c"), "/p/api-old2": chip("central/ag-4d5e6f"),
      "/p/api-fresh": chip("central/ag-7a8b9c"), "/p/api-human": chip("feat/login"), "/p/api-busy": chip("central/ag-0d0d0d"),
    },
    lastActive: { "/p/api-old1": ago(14), "/p/api-old2": ago(21), "/p/api-fresh": ago(2), "/p/api-human": ago(20), "/p/api-busy": ago(20) },
  });

  test("only idle agent worktrees older than 7 days fold; a human branch, a fresh one and a running one stay", () => {
    const api = buildSidebar(input()).flat.find((p) => p.root.id === "/p/api")!;
    const { fresh, old } = splitWorktrees(api.worktrees, NOW);
    expect(old.map((w) => w.git?.branch).sort()).toEqual(["central/ag-1a2b3c", "central/ag-4d5e6f"]);
    expect(fresh.map((w) => w.git?.branch).sort()).toEqual(["central/ag-0d0d0d", "central/ag-7a8b9c", "feat/login"]);
    expect(OLD_WORKTREE_DAYS).toBe(7);
    expect(isAgentWorktree({ ...api, git: null, root: { ...api.root, path_display: "/p/api/.claude/worktrees/x" } })).toBe(true); // the app's own agent worktrees
  });

  test("the tree shows '+2 old worktrees' collapsed, not their branches, and keeps the others", () => {
    const model = buildSidebar(input());
    const html = renderToStaticMarkup(createElement(ProjectsTree, {
      model, selected: undefined, chatId: undefined, now: NOW, editable: true, folded: new Set<string>(), onFold: noop, renaming: null, setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop,
      handlers: { onOpen: noop, onNewChat: noop, onMenu: noop, onChatMenu: noop },
    }));
    expect(html).toContain("+2 old worktrees");
    expect(html).toMatch(/aria-label="2 old worktrees in api, folded"[^>]*aria-expanded="false"/);
    expect(html).not.toContain("central/ag-1a2b3c");
    expect(html).toContain("feat/login");
    expect(html).toContain("central/ag-7a8b9c");
  });

  test("a hidden worktree's chats still reach the project row, the group and the bell", () => {
    const withChat = { ...input(["/p/api-human"]), managers: [mgr("hc", "/p/api-human", "needs_you")] };
    const model = buildSidebar(withChat);
    const api = model.flat.find((p) => p.root.id === "/p/api")!;
    expect(api.worktrees.map((w) => w.root.id)).not.toContain("/p/api-human");
    expect(api.markers.needs).toBe(false); // the row itself is quiet; its family is not:
    expect(model.groups[0]!.markers.needs).toBe(true);
    expect(model.attention.map((a) => [a.chat, a.kind])).toEqual([["hc", "needs"]]);
    const filtered = buildSidebar({ ...withChat, filters: { ...NO_FILTERS, status: ["needs"] } });
    expect(filtered.flat.map((p) => p.root.id)).toContain("/p/api"); // the status filter sees it too
  });

  test("a hidden worktree leaves the rows but stays reachable: the project counts it and Show brings it back", () => {
    const api = buildSidebar(input(["/p/api-human"])).flat.find((p) => p.root.id === "/p/api")!;
    expect(api.worktrees.map((w) => w.root.id)).not.toContain("/p/api-human");
    expect(api.hiddenWorktrees).toEqual(["/p/api-human"]);
    const hidden = hideRows(["/p/api-human", "/p/api-human"])(emptySidebar());
    expect(hidden.hidden).toEqual(["/p/api-human"]);
    expect(showRows(["/p/api-human"])(hidden).hidden).toEqual([]);
  });
});

describe("deleting a chat", () => {
  const picks = [{ id: "m1", live: true, sessionId: "s1", title: "One" }, { id: "s2", live: false, sessionId: "s2", title: "Two" }];

  const allGo = async (ids: string[]): Promise<TrashCheck> => ({ ids, skipped: [] });

  test("open chats are stopped first, then every session goes to the trash in one call, and the answer carries the Undo batch", async () => {
    const calls: string[] = [];
    const answer = await deleteChats(picks, { check: allGo, forget: async (id) => void calls.push(`stop ${id}`), trash: async (ids) => (calls.push(`trash ${ids}`), { batch: "b1", trashed: ids, skipped: [], more: false }) });
    expect(calls).toEqual(["stop m1", "trash s1,s2"]);
    expect(answer.batch).toBe("b1");
    expect(deletedText(answer)).toBe("Deleted 2 chats.");
  });

  test("a chat that will not stop leaves everything in place, and the error names what already stopped", async () => {
    let trashed = false;
    const live = [...picks, { id: "m3", live: true, sessionId: "s3", title: "Three" }];
    const err = await deleteChats(live, { check: allGo, forget: async (id) => { if (id === "m3") throw new Error("busy"); }, trash: async () => { trashed = true; throw new Error("unreachable"); } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChatActionError);
    expect(err).toMatchObject({ stage: "stop", stopped: ['"One"'] });
    expect(actionFailure("delete", err)).toBe('a chat could not be stopped, so nothing was deleted. Already stopped: "One". Try again; if it keeps failing, Logs has the details.');
    expect(trashed).toBe(false);
  });

  test("a mix: the running chat is skipped and never stopped, the stopped one and the open idle one go, the missing one is counted", async () => {
    const mix = [
      { id: "m1", live: true, sessionId: "m1", title: "Idle open" }, { id: "m2", live: true, sessionId: "m2", title: "Running" },
      { id: "s3", live: false, sessionId: "s3", title: "Stopped" }, { id: "s4", live: false, sessionId: "s4", title: "Gone" },
    ];
    const calls: string[] = [];
    const check = async (ids: string[]): Promise<TrashCheck> => ({ ids: ids.filter((id) => id !== "m2"), skipped: [{ id: "m2", reason: "it is working" }] });
    const answer = await deleteChats(mix, { check, forget: async (id) => void calls.push(`stop ${id}`),
      trash: async (ids) => (calls.push(`trash ${ids}`), { batch: "b", trashed: ids.filter((id) => id !== "s4"), skipped: [{ id: "s4", reason: "already deleted, or not on this computer" }], more: false }) });
    expect(calls).toEqual(["stop m1", "trash m1,s3,s4"]);
    const titles = new Map(mix.map((p) => [p.sessionId, p.title]));
    expect(deletedText(answer, (id) => titles.get(id))).toBe('Deleted 2 chats. Kept: "Running" (it is working), "Gone" (already deleted, or not on this computer).');
  });

  test("nothing picked sends no request; only running chats sends the check but no stop and no delete", async () => {
    const never = async (): Promise<never> => { throw new Error("no request expected"); };
    expect(await deleteChats([], { check: never, forget: never, trash: never })).toEqual({ batch: "", trashed: [], skipped: [], more: false });
    const busy = await deleteChats([picks[0]!], { check: async () => ({ ids: [], skipped: [{ id: "s1", reason: "it is working" }] }), forget: never, trash: never });
    expect(deletedText(busy, () => "One")).toBe('Nothing was deleted. Kept: "One" (it is working).');
    expect(deletedText({ batch: "", trashed: [], skipped: [], more: false })).toBe("Nothing to delete.");
  });

  test("an open chat with no transcript yet is deleted by stopping it (no trash call, no Undo batch); a past one with none is left to the server", async () => {
    const calls: string[] = [];
    const mix = [{ id: "m1", live: true, sessionId: "m1", title: "Empty open" }, { id: "s2", live: false, sessionId: "s2", title: "Saved" }];
    const answer = await deleteChats(mix, { check: async (ids) => ({ ids, skipped: [], empty: ["m1"] }), forget: async (id) => void calls.push(`stop ${id}`),
      trash: async (ids) => (calls.push(`trash ${ids}`), { batch: "b", trashed: ids, skipped: [], more: false }) });
    expect(calls).toEqual(["stop m1", "trash s2"]);
    expect(answer.trashed).toEqual(["m1", "s2"]);
    const only = await deleteChats([mix[0]!], { check: async (ids) => ({ ids, skipped: [], empty: ids }), forget: async () => {}, trash: async () => { throw new Error("no trash call expected"); } });
    expect(only).toEqual({ batch: "", trashed: ["m1"], skipped: [], more: false });
    expect(deletedText(only)).toBe("Deleted 1 chat.");
  });

  test("double click: a delete already in flight claims its chats, so a repeat claims nothing; others still go", () => {
    const inFlight = new Set<string>();
    expect(claimPicks(picks, inFlight).map((p) => p.id)).toEqual(["m1", "s2"]);
    expect(claimPicks(picks, inFlight)).toEqual([]);
    expect(claimPicks([...picks, { id: "s9", live: false, sessionId: "s9" }], inFlight).map((p) => p.id)).toEqual(["s9"]);
  });

  test("a failed trash is worded for the owner, never the raw API text; the confirm counts the kinds", async () => {
    const err = await deleteChats([picks[1]!], { check: allGo, forget: async () => {}, trash: async () => { throw new Error("POST /api/workspace/chats/trash failed (400): ids: name at least one chat"); } }).catch((e: unknown) => e);
    const text = actionFailure("delete", err);
    expect(text).toBe("the dashboard did not finish it. Try again; if it keeps failing, Logs has the details.");
    expect(text).not.toContain("/api/");
    expect(deleteSummary(picks)).toBe("1 open chat (stopped first) and 1 earlier chat.");
    expect(deleteSummary([picks[1]!, picks[1]!])).toBe("2 earlier chats.");
  });

  test("a working chat, one starting and one waiting for you cannot be deleted, with the reason; idle ones can", () => {
    expect(deleteBlock({ status: "working" })).toContain("Stop it first");
    expect(deleteBlock({ status: "starting" })).not.toBeNull();
    expect(deleteBlock({ status: "needs_you" })).toContain("waiting for you");
    for (const s of ["waiting", "suspended", "stuck", "exited"] as const) expect(deleteBlock({ status: s })).toBeNull();
  });

  test("the sub-row menu offers Archive and Delete; Delete is off with the reason while the chat works", () => {
    const model = buildSidebar({ roots: [root("/p/api")], doc: emptySidebar(), titleOf: () => "Fix login", sort: "manual", filters: NO_FILTERS, query: "", now: NOW, managers: [mgr("c1", "/p/api", "working")] });
    const chat = model.flat[0]!.chats[0]!;
    const html = (c: typeof chat) => renderToStaticMarkup(createElement(SidebarMenus, {
      menu: { kind: "chat", at: { x: 1, y: 1 }, chat: c }, doc: emptySidebar(), model, editable: true, setMenu: noop, apply: noop, onReorder: noop, worktree: null, onRemoveWorktree: noop,
      onArchiveChat: noop, onDeleteChat: noop, onHidden: noop, onNewChat: noop, onNewGroup: noop, onRename: noop, onDelete: noop, onClosed: noop,
    }));
    const busy = html(chat);
    expect(busy).toContain("Archive");
    expect(busy).toMatch(/<button[^>]*role="menuitem"[^>]*disabled=""[^>]*>.*Delete….*Stop it first/);
    expect(html({ ...chat, status: "waiting" })).not.toMatch(/disabled=""/);
  });
});

describe("worktree row menu", () => {
  const model = buildSidebar({
    roots: [root("/p/api"), root("/p/api-wt")], doc: emptySidebar(), titleOf: () => "t", sort: "manual", filters: NO_FILTERS, query: "", now: NOW, managers: [],
    git: { "/p/api": { branch: "main", dirty: false, main: true, repo: null }, "/p/api-wt": { branch: "feat/x", dirty: false, main: false, repo: "/p/api" } },
  });
  const main = model.flat[0]!;
  const wt = main.worktrees[0]!;
  const html = (node: typeof wt, worktree: Parameters<typeof SidebarMenus>[0]["worktree"]) => renderToStaticMarkup(createElement(SidebarMenus, {
    menu: { kind: "project", at: { x: 1, y: 1 }, node }, doc: emptySidebar(), model, editable: true, setMenu: noop, apply: noop, onReorder: noop, worktree, onRemoveWorktree: noop,
    onArchiveChat: noop, onDeleteChat: noop, onHidden: noop, onNewChat: noop, onNewGroup: noop, onRename: noop, onDelete: noop, onClosed: noop,
  }));

  test("Hide is always there; Remove is off while checking and with the server's reason, on only when removable", () => {
    expect(html(wt, null)).toContain("Hide from sidebar");
    expect(html(wt, { id: "/p/api-wt", check: "checking" })).toMatch(/disabled=""[^>]*>.*Remove worktree….*Checking/);
    expect(html(wt, { id: "/p/api-wt", check: { removable: false, reason: "It has uncommitted or untracked files" } })).toMatch(/disabled=""[^>]*>.*Remove worktree….*uncommitted/);
    expect(html(wt, { id: "/p/api-wt", check: { removable: true } })).not.toMatch(/disabled=""/);
  });

  test("the main checkout gets neither Hide nor Remove", () => {
    const out = html(main, null);
    expect(out).not.toContain("Hide from sidebar");
    expect(out).not.toContain("Remove worktree");
  });
});

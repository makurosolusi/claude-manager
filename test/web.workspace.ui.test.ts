import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyView, mergeSnapshot } from "../src/web/components/manager.session.model.tsx";
import { ChatThread } from "../src/web/components/workspace.chat.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { stateOf } from "../src/web/components/workspace.recents.tsx";
import { clampPanelWidth, PANEL_MIN_PX } from "../src/web/components/workspace.split.tsx";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { groupRecents, modelShort, modeShort, recentGroup, riskyMode } from "../src/web/lib/workspace.model.ts";
import { chatTitle } from "../src/web/lib/workspace.use.ts";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import { buildSidebar, NO_FILTERS } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";

// test-only fixtures
const noop = () => {};
const NOW = new Date(2026, 11, 3, 15, 0, 0);
const at = (daysAgo: number, hour = 10) => new Date(2026, 11, 3 - daysAgo, hour).toISOString();
const root = { id: "r1", name: "acme", path_display: "/p/acme" };
const live = (over: Record<string, unknown>) => ({ id: "c1", cwd: "/p/acme", name: undefined, status: "waiting", createdAt: at(0), lastEventAt: null, ...over }) as never;

describe("recents grouping", () => {
  test("a time falls in Today, Yesterday, Previous 7 days or Older by calendar day", () => {
    expect(recentGroup(at(0, 1), NOW)).toBe("Today");
    expect(recentGroup(at(1, 23), NOW)).toBe("Yesterday");
    expect(recentGroup(at(6), NOW)).toBe("Previous 7 days");
    expect(recentGroup(at(30), NOW)).toBe("Older");
    expect(recentGroup(null, NOW)).toBe("Older");
  });

  test("groups keep the item order and drop empty groups", () => {
    const g = groupRecents([{ t: at(0) }, { t: at(9) }, { t: at(0, 8) }], (i) => i.t, NOW);
    expect(g.map((x) => [x.group, x.items.length])).toEqual([["Today", 2], ["Older", 1]]);
  });

  test("a live chat shows the owner's name, else the record's title, else its folder and day, never \"Untitled chat\"", () => {
    const c = (over: Record<string, unknown>) => ({ cwd: "/p/acme", createdAt: "2026-12-03T12:00:00Z", ...over }) as never;
    expect(chatTitle(c({ title: "Fix the login form" }))).toBe("Fix the login form");
    expect(chatTitle(c({ name: "Named", title: "Named" }))).toBe("Named");
    expect(chatTitle(c({ title: "[claude-manager] Message sent with the command line by cli:\nOrder: ship it" }))).toBe("Order: ship it");
    expect(chatTitle(c({}))).toBe("acme · 2026-12-03");
  });

  test("the rail groups rows, marks state, and offers row actions on every chat", () => {
    const html = renderToStaticMarkup(createElement(WorkspaceRail, {
      roots: [root], root, chatId: "c1", onNavigate: noop,
      recents: { live: [live({ status: "working", sessionId: "s1", title: "First question" })], past: [{ sessionId: "s9", title: "Old chat", cwd: null, lastTs: at(40), continueOptions: ["resume"], agent: "claude" }], loaded: true, more: false, loadMore: noop },
    }));
    expect(html).toContain('aria-label="Search chats"');
    expect(html).not.toContain('aria-label="New chat"'); // the header pencil is gone; New chat lives in the project menu and the empty state
    expect(html).toContain(">Older<");
    expect(html).toContain("First question");
    expect(html).toContain('aria-label="Working"');
    expect(html.match(/aria-label="More for (First question|Old chat)"/g)).toHaveLength(2); // open and past
    expect(html).toContain("Find a project");
  });

  test("the projects sidebar titles chats of a project that is not open, the same whichever project is open", () => {
    const roots = [{ ...root, id: "/p/acme" }, { id: "/p/shop", name: "shop", path_display: "/p/shop" }];
    const managers = [live({ id: "c1", title: "Fix the login form" }), live({ id: "c2", cwd: "/p/shop", status: "working", title: "Invoice export bug" })];
    // the rail hands `chatTitle` to the projects pane as `titleOf`: the row title depends on the chat alone, never on the open project
    const model = buildSidebar({ roots, doc: emptySidebar(), managers, titleOf: chatTitle, sort: "manual", filters: NO_FILTERS, query: "", now: NOW.getTime() });
    const tree = (open: string) => renderToStaticMarkup(createElement(ProjectsTree, { model, selected: open, chatId: undefined, now: NOW.getTime(), editable: false, folded: new Set(), onFold: noop,
      renaming: null, setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop, handlers: { onOpen: noop, onNewChat: noop, onMenu: noop, onChatMenu: noop, teams: [] } } as never));
    for (const html of [tree("/p/acme"), tree("/p/shop")]) {
      expect(html).toContain("Invoice export bug");
      expect(html).toContain("Fix the login form");
      expect(html).not.toContain("Untitled chat");
    }
  });

  test("state dots: working, needs you and paused; idle has none", () => {
    expect(stateOf("working")?.label).toBe("Working");
    expect(stateOf("needs_you")?.label).toBe("Needs you");
    expect(stateOf("stuck")?.label).toBe("Paused");
    expect(stateOf("suspended")).toBeNull(); // said in words: "· paused"
    expect(stateOf("waiting")).toBeNull();
  });
});

describe("composer chips and controls", () => {
  test("models read as a short family and version", () => {
    expect(modelShort("claude-sonnet-4-6")).toBe("Sonnet 4.6");
    expect(modelShort("claude-opus-4-1-20250805")).toBe("Opus 4.1");
    expect(modelShort("claude-haiku-4-5-20251001")).toBe("Haiku 4.5");
    expect(modelShort("opus")).toBe("Opus");
    expect(modelShort(undefined)).toBe("Default model");
    expect(modelShort("gpt-x")).toBe("gpt-x");
  });

  test("modes read short; acting without asking is flagged", () => {
    expect(["default", "acceptEdits", "plan", "bypassPermissions"].map(modeShort)).toEqual(["Ask", "Auto-edit", "Plan", "Bypass"]);
    expect(modeShort(null)).toBe("Default mode");
    expect(riskyMode("bypassPermissions")).toBe(true);
    expect(riskyMode("plan")).toBe(false);
  });

  test("the + menu offers upload, and mentioning a file when the panel can open", () => {
    const attach = { items: [], notice: null, add: async () => {}, remove: noop, clear: noop, uploading: false, failed: false };
    const html = (over: Record<string, unknown>) => renderToStaticMarkup(createElement(WorkspaceComposer, { onSend: noop, working: false, onStop: noop, onNewChat: noop, meta: EMPTY_META, attach, placeholder: "x", ...over } as never));
    expect(html({})).toContain("Upload files or images");
    expect(html({})).not.toContain("Mention a project file");
    expect(html({ onBrowse: noop })).toContain("Mention a project file");
  });
});

describe("messages", () => {
  const view = mergeSnapshot(emptyView(), [
    { type: "user", uuid: "u1", text: "check the repo" },
    { type: "message", msgId: "m1", text: "", toolUses: [{ id: "t1", name: "Read", input: { file_path: "a.ts" } }] },
    { type: "tool_result", toolUseId: "t1", isError: false, preview: "x" },
    { type: "message", msgId: "m2", text: "All good.", toolUses: [] },
  ]);
  const thread = (over: Record<string, unknown>) => renderToStaticMarkup(createElement(ChatThread, {
    view, earlier: { items: [], before: null, loading: false, error: null }, onLoadEarlier: noop, hasTranscript: false, pending: [], onDismissPending: noop, running: false, ...over,
  } as never));

  test("Retry shows under the last reply only when idle and asked for", () => {
    expect(thread({ onRetry: noop })).toContain('aria-label="Retry"');
    expect(thread({ onRetry: noop, running: true })).not.toContain('aria-label="Retry"');
    expect(thread({})).not.toContain('aria-label="Retry"');
  });

  test("a tool call folds into one compact line that says what it did", () => {
    const html = thread({});
    expect(html).toContain("1 work step");
    expect(html).toContain('title="Read 1 file"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="done"');
  });
});

describe("panel split", () => {
  test("the width stays between the minimum and what leaves the chat room", () => {
    expect(clampPanelWidth(100, 1600)).toBe(PANEL_MIN_PX);
    expect(clampPanelWidth(500, 1600)).toBe(500);
    expect(clampPanelWidth(1500, 1600)).toBe(1200);
    expect(clampPanelWidth(600, 600)).toBe(PANEL_MIN_PX);
  });
});

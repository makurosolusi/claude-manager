import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { ProjectsTree } from "../src/web/components/workspace.projects.tree.tsx";
import { ProjectsHeader } from "../src/web/components/workspace.projects.header.tsx";
import { chatToOpen, rememberChat } from "../src/web/lib/workspace.sidebar.last.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { buildSidebar, NO_FILTERS } from "../src/web/lib/workspace.sidebar.model.ts";
import { DEFAULT_PREFS, parsePrefs } from "../src/web/lib/workspace.sidebar.use.ts";
import { LIMITS } from "../src/server/workspace.sidebar.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";

const noop = () => {};
const NOW = Date.parse("2026-12-06T12:00:00Z");
const root = { id: "r1", name: "acme", path_display: "/p/acme" };
const mgr = (id: string, at: string) => ({ id, cwd: "/p/acme", status: "waiting", createdAt: at, lastEventAt: at }) as ManagerRow;

describe("project header click", () => {
  const chats = [{ id: "top" }, { id: "second" }, { id: "third" }];

  test("selects the chat last open in the project", () => {
    expect(chatToOpen(chats, "third")).toBe("third");
  });

  test("falls back to the top chat with none stored, or when the stored chat is gone", () => {
    expect(chatToOpen(chats, undefined)).toBe("top");
    expect(chatToOpen(chats, "deleted")).toBe("top");
  });

  test("a project with no chat opens a new chat (nothing to select)", () => {
    expect(chatToOpen([], undefined)).toBeUndefined();
    expect(chatToOpen([], "deleted")).toBeUndefined();
  });

  test("the last chat is kept per project, newest project last, capped, and survives a prefs round trip", () => {
    const a = rememberChat({}, "/p/a", "c1");
    expect(rememberChat(a, "/p/a", "c1")).toBe(a); // no change: no write
    expect(rememberChat(a, "/p/a", "c2")).toEqual({ "/p/a": "c2" });
    const many = Array.from({ length: LIMITS.orderedProjects + 5 }, (_, n) => n).reduce((acc, n) => rememberChat(acc, `/p/${n}`, `c${n}`), {} as Record<string, string>);
    expect(Object.keys(many)).toHaveLength(LIMITS.orderedProjects);
    expect(many["/p/0"]).toBeUndefined();
    expect(parsePrefs(JSON.stringify({ ...DEFAULT_PREFS, lastChat: { "/p/a": "c1", "/p/b": 7 } })).lastChat).toEqual({ "/p/a": "c1" });
  });
});

describe("chats rail header", () => {
  const rail = (live: ManagerRow[]) => renderToStaticMarkup(createElement(WorkspaceRail, {
    roots: [root], root, chatId: undefined, recents: { live, past: [], loaded: true, more: false, loadMore: noop }, onNavigate: noop,
  }));

  test("has no pencil (New chat) icon button, with chats or without", () => {
    expect(rail([mgr("c1", "2026-12-06T09:00:00Z")])).not.toContain('aria-label="New chat"');
    expect(rail([])).not.toContain('aria-label="New chat"');
  });

  test("an empty project shows one clear New chat button in its empty state", () => {
    const html = rail([]);
    expect(html).toContain("Your chats will show up here.");
    expect(html.match(/>New chat</g)).toHaveLength(1);
    expect(html).toMatch(/<a href="#\/workspace\?root=r1"[^>]*>(?:<svg.*?<\/svg>)?New chat<\/a>/);
  });
});

describe("projects header title", () => {
  const header = renderToStaticMarkup(createElement(ProjectsHeader, {
    attention: [], now: NOW, filters: NO_FILTERS, sort: "manual", groups: [], editable: true,
    onFilters: noop, onSort: noop, onOpenItem: noop, onNewGroup: noop, onNavigate: noop,
  }));

  test("the Projects heading is screen-reader only at every width, so it never truncates to a lone P", () => {
    expect(header).toMatch(/<h2 class="sr-only">Projects<\/h2>/);
    expect(header).not.toMatch(/<h2[^>]*truncate/);
    expect(header).toMatch(/<span aria-hidden="true" class="flex-1"><\/span>/); // spacer keeps icons right-aligned, always
  });
});

describe("project row layout", () => {
  const rows = (git: boolean, cost: number) => {
    const model = buildSidebar({
      roots: [{ id: "/p/api", name: "api", path_display: "/p/api" }], doc: emptySidebar(), titleOf: (m) => `chat ${m.id}`, sort: "manual", filters: NO_FILTERS, query: "", now: NOW,
      managers: [{ id: "c1", cwd: "/p/api", status: "waiting", createdAt: "2026-12-06T11:00:00Z", lastEventAt: "2026-12-06T11:00:00Z" } as ManagerRow],
      git: git ? { "/p/api": { branch: "feature/a-very-long-branch-name", dirty: true, main: true, repo: null } } : {}, cost: { "/p/api": cost },
    });
    return renderToStaticMarkup(createElement(ProjectsTree, {
      model, selected: undefined, chatId: undefined, now: NOW, editable: true, folded: new Set<string>(), onFold: noop, renaming: null, setRenaming: noop, apply: noop, onReorder: noop, onGroupMenu: noop,
      handlers: { onOpen: noop, onNewChat: noop, onMenu: noop, onChatMenu: noop },
    }));
  };

  test("the branch is a second small muted truncated line under the name, with a title tooltip", () => {
    const html = rows(true, 0);
    expect(html).toMatch(/title="\/p\/api"[^>]*>api<\/span>.*<span data-slot="branch"[^>]*text-\[11px\][^>]*text-muted-foreground[^>]*title="Branch feature\/a-very-long-branch-name, uncommitted changes"><span class="truncate">feature\/a-very-long-branch-name<\/span>/);
    expect(html).toContain("min-w-0 flex-1 flex-col"); // name and branch share one shrinking column
    expect(html).not.toContain("max-w-[40%]"); // the old inline chip is gone
  });

  test("a project without git keeps one line; the age slot is fixed width and the plug never shrinks", () => {
    const html = rows(false, 0);
    expect(html).not.toContain('data-slot="branch"');
    expect(html).toContain("w-8 flex-none text-right");
    expect(html).toContain('aria-label="Manager connected"');
  });

  test("today's spend sits in the name tooltip, not as text on the row", () => {
    const html = rows(true, 1.5);
    expect(html).toMatch(/title="\/p\/api\nSpent today \$1\.5\d*"/);
    expect(html).not.toMatch(/>\$1\.5/);
  });
});

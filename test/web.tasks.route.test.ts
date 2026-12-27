import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TasksDrawer, TasksPanel } from "../src/web/components/tasks.panel.tsx";
import { WorkBoard } from "../src/web/components/work.board.tsx";
import { WorkspaceFrame } from "../src/web/components/workspace.frame.tsx";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { chatActionsShown, closeHref, closeTasks, escClosesTasks, OVERLAY_OPEN, placeHref, rangeOf, rangeParams,tasksHref, tasksPlace, toggleHref } from "../src/web/lib/tasks.route.ts";

// test-only: page params as the hash router hands them over
import { keepChatsOpen } from "./chats.open.ts";

keepChatsOpen();
const at = (hash: string) => parseHash(hash).params;
const esc = { key: "Escape", defaultPrevented: false };

describe("the timeline's stretch", () => {
  test("round trip; defaults are left out and bad values fall back", () => {
    expect(rangeOf(at("#/tasks?scale=month&at=1700000000000"))).toEqual({ scale: "month", at: 1_700_000_000_000 });
    expect(rangeParams({ scale: "week", at: 5 })).toEqual({ scale: "week", at: "5" });
    expect(rangeParams({ scale: "day", at: null })).toEqual({});
    for (const scale of ["hour", "day", "week", "month"]) expect(rangeOf(new URLSearchParams({ scale })).scale).toBe(scale as "day");
    for (const bad of ["scale=year&at=-1", "scale=&at=1.5", "at=1e99", "at=99999999999999999", "at=soon"]) expect(rangeOf(new URLSearchParams(bad))).toEqual({ scale: "day", at: null });
  });

  test("panel and full view keep it, closing drops it", () => {
    const p = at("#/workspace?root=r&chat=c&tasks=1&mode=timeline&scale=day&at=5");
    expect(placeHref(p, "full")).toBe("#/workspace?root=r&chat=c&view=tasks&mode=timeline&scale=day&at=5");
    expect(closeHref(p)).toBe("#/workspace?root=r&chat=c");
  });
});

describe("where Tasks shows", () => {
  test("off, panel (tasks=1) or full (view=tasks, older links too)", () => {
    expect(tasksPlace(at("#/workspace?root=r&chat=c"))).toBe("off");
    expect(tasksPlace(at("#/workspace?root=r&chat=c&tasks=1"))).toBe("panel");
    expect(tasksPlace(at("#/workspace?view=tasks&task=T-2"))).toBe("full");
  });
});

describe("the sidebar toggle", () => {
  test("open -> close returns to the same chat; a second click never leaves Tasks open", () => {
    const chat = at("#/workspace?root=r&chat=c");
    const open = toggleHref(chat);
    expect(open).toBe("#/workspace?root=r&chat=c&tasks=1");
    expect(open).not.toContain("mode=");
    expect(tasksPlace(at(open))).toBe("panel");
    const closed = toggleHref(at(open));
    expect(closed).toBe("#/workspace?root=r&chat=c");
    expect(tasksPlace(at(closed))).toBe("off");
  });

  test("from the full view it goes back to the chat it came from, dropping the filters and open task", () => {
    expect(toggleHref(at("#/workspace?root=r&chat=c&view=tasks&status=todo&task=T-3"))).toBe("#/workspace?root=r&chat=c");
  });

  test("a new-chat page (no chat) opens and closes on the project", () => {
    expect(toggleHref(at("#/workspace?root=r"))).toBe("#/workspace?root=r&tasks=1");
    expect(closeHref(at("#/workspace?root=r&tasks=1"))).toBe("#/workspace?root=r");
  });
});

describe("links inside Tasks keep where it shows", () => {
  test("filters and an open task stay in the panel and keep the chat", () => {
    const p = at("#/workspace?root=r&chat=c&tasks=1&mode=list");
    const href = tasksHref(p, { view: "tasks", mode: "list", status: "todo,review", task: "T-4" });
    expect(tasksPlace(at(href))).toBe("panel");
    expect(at(href).get("chat")).toBe("c");
    expect(at(href).get("status")).toBe("todo,review");
    expect(at(href).get("view")).toBeNull();
  });

  test("in the full view they stay full", () => {
    expect(tasksHref(at("#/workspace?root=r&view=tasks"), { view: "tasks", q: "auth" })).toBe("#/workspace?root=r&view=tasks&q=auth");
  });

  test("on the all-projects page they stay there, without a view or scope", () => {
    expect(tasksHref(at("#/tasks"), { view: "tasks", scope: "all", task: "T-4" }, "/tasks")).toBe("#/tasks?task=T-4");
    expect(tasksHref(at("#/tasks?q=auth"), {}, "/tasks")).toBe("#/tasks");
  });

  test("Full view and back to the side keep chat and filters", () => {
    const p = at("#/workspace?root=r&chat=c&tasks=1&mode=list&agent=coder");
    expect(placeHref(p, "full")).toBe("#/workspace?root=r&chat=c&view=tasks&mode=list&agent=coder");
    expect(placeHref(at(placeHref(p, "full")), "panel")).toBe("#/workspace?root=r&chat=c&tasks=1&mode=list&agent=coder");
  });
});

describe("closing", () => {
  test("replaces the history entry with the chat, so browser Back does not reopen Tasks", () => {
    const calls: string[] = [];
    closeTasks(at("#/workspace?root=r&chat=c&tasks=1&mode=list&task=T-1"), { replace: (href: string | URL) => void calls.push(String(href)) });
    expect(calls).toEqual(["#/workspace?root=r&chat=c"]);
  });

  test("the panel's Close and Back links close by replacing too", () => {
    const html = renderToStaticMarkup(createElement(TasksPanel, { place: "full", params: at("#/workspace?root=r&chat=c&view=tasks"), children: null }));
    expect(html.match(/href="#\/workspace\?root=r&amp;chat=c"/g)?.length).toBe(2);
  });
});

describe("the full Tasks view does not act on the hidden chat", () => {
  test("Rename, Delete and the technical view only where the chat is on screen", () => {
    expect(chatActionsShown("full")).toBe(false);
    expect(chatActionsShown("panel")).toBe(true);
    expect(chatActionsShown("off")).toBe(true);
  });

  test("the full view's header then has no Rename and no chat menu items", () => {
    const html = renderToStaticMarkup(createElement(WorkspaceFrame, { rail: () => null, title: "Tasks", newChatHref: "#/workspace", open: false, setOpen: () => {}, children: null }));
    expect(html).not.toContain("Rename chat");
    expect(html).not.toContain("Open technical view");
    expect(html).not.toMatch(/data-more="(rename|details|delete|minimize)"/);
  });
});

describe("Esc", () => {
  test("an open Work board or worker view is the top layer: it takes Esc, Tasks stays", () => {
    expect(OVERLAY_OPEN.split(", ")).toContain("[data-overlay]");
    const board = { managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], steps: [], debt: [], card: null }; // test-only
    const html = renderToStaticMarkup(createElement(WorkBoard, { board, loading: false, error: null, onClose: () => {} } as unknown as Parameters<typeof WorkBoard>[0]));
    expect(html).toMatch(/<aside data-overlay="true"[^>]*aria-label="Work board"/);
    expect(escClosesTasks(esc, true, false)).toBe(false);
  });

  test("closes Tasks when nothing else wants it", () => {
    expect(escClosesTasks(esc, false, false)).toBe(true);
  });
  test("a dialog or menu that is open gets it first", () => {
    expect(escClosesTasks(esc, true, false)).toBe(false);
  });
  test("typing in the chat composer keeps its own Esc", () => {
    expect(escClosesTasks(esc, false, true)).toBe(false);
  });
  test("used or modified keys and other keys do nothing", () => {
    expect(escClosesTasks({ ...esc, defaultPrevented: true }, false, false)).toBe(false);
    expect(escClosesTasks({ ...esc, shiftKey: true }, false, false)).toBe(false);
    expect(escClosesTasks({ key: "Enter", defaultPrevented: false }, false, false)).toBe(false);
  });
});

describe("panel, drawer and full view", () => {
  const panel = (place: "panel" | "full", hash: string) => renderToStaticMarkup(createElement(TasksPanel, { place, params: at(hash), children: createElement("p", null, "list") }));

  test("beside the chat: a Full view link and a visible Close back to the chat", () => {
    const html = panel("panel", "#/workspace?root=r&chat=c&tasks=1&mode=list");
    expect(html).toContain('aria-label="Close tasks"');
    expect(html).toContain('href="#/workspace?root=r&amp;chat=c"');
    expect(html).toContain('aria-label="Full view"');
    expect(html).toContain('href="#/workspace?root=r&amp;chat=c&amp;view=tasks&amp;mode=list"');
  });

  test("full view: Back to chat, and Back alone without a chat", () => {
    expect(panel("full", "#/workspace?root=r&chat=c&view=tasks")).toContain("Back to chat");
    const bare = panel("full", "#/workspace?root=r&view=tasks");
    expect(bare).toContain(">Back</a>");
    expect(bare).toContain('aria-label="Show beside the chat"');
  });

  const frame = (docked: boolean) => renderToStaticMarkup(createElement(WorkspaceFrame, {
    rail: () => null, title: "Chat", newChatHref: "#/workspace", open: false, setOpen: () => {},
    panel: { node: createElement("div", { id: "files" }), open: true, toggle: () => {} },
    tasks: { node: createElement("div", { id: "tasks-node" }), docked },
    children: createElement("main", null, "chat"),
  }));

  // Files stepping aside needs the wide layout (matchMedia), so the browser check covers it.
  test("docked: Tasks gets its own resizable split at its own default width", () => {
    const html = frame(true);
    expect(html).toMatch(/<div style="width:480px"[^>]*><div role="separator"[^>]*aria-label="Resize panel"[^>]*><\/div><div id="tasks-node"><\/div><\/div>/);
    expect(html).not.toContain('role="dialog" aria-label="Tasks"');
  });

  test("below 1100 px: the frame shows the drawer node itself, outside any split", () => {
    const html = frame(false);
    expect(html).toContain('id="tasks-node"');
    expect(html).not.toMatch(/<div style="width:480px"/);
  });

  test("the drawer is a native modal dialog (inert page behind, focus kept inside)", () => {
    const html = renderToStaticMarkup(createElement(TasksDrawer, { params: at("#/workspace?root=r&chat=c&tasks=1"), children: createElement("p", null, "list") }));
    expect(html).toMatch(/^<dialog aria-label="Tasks"/);
    expect(html).toContain("backdrop:bg-foreground/40");
  });

  test("the sidebar entry is a toggle button, not a link", () => {
    const root = { id: "/p", name: "p" };
    const html = renderToStaticMarkup(createElement(WorkspaceRail, { roots: [root], root, chatId: undefined, onNavigate: () => {}, recents: { live: [], past: [], loaded: true, more: false, loadMore: () => {} } } as unknown as Parameters<typeof WorkspaceRail>[0]));
    expect(html).toMatch(/<button type="button" aria-pressed="false"[^>]*>.*?Tasks<\/button>/);
    expect(html).not.toContain("view=tasks");
  });
});

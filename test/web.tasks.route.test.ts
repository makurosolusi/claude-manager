import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TasksPanel } from "../src/web/components/tasks.panel.tsx";
import { WorkspaceFrame } from "../src/web/components/workspace.frame.tsx";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { closeHref, escClosesTasks, placeHref, tasksHref, tasksPlace, toggleHref } from "../src/web/lib/tasks.route.ts";

// test-only: page params as the hash router hands them over
const at = (hash: string) => parseHash(hash).params;
const esc = { key: "Escape", defaultPrevented: false };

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
    expect(open).toBe("#/workspace?root=r&chat=c&tasks=1&mode=list");
    expect(tasksPlace(at(open))).toBe("panel");
    const closed = toggleHref(at(open));
    expect(closed).toBe("#/workspace?root=r&chat=c");
    expect(tasksPlace(at(closed))).toBe("off");
  });

  test("from the full view it goes back to the chat it came from, dropping the filters and open task", () => {
    expect(toggleHref(at("#/workspace?root=r&chat=c&view=tasks&status=todo&task=T-3"))).toBe("#/workspace?root=r&chat=c");
  });

  test("a new-chat page (no chat) opens and closes on the project", () => {
    expect(toggleHref(at("#/workspace?root=r"))).toBe("#/workspace?root=r&tasks=1&mode=list");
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

  test("Full view and back to the side keep chat and filters", () => {
    const p = at("#/workspace?root=r&chat=c&tasks=1&mode=list&agent=coder");
    expect(placeHref(p, "full")).toBe("#/workspace?root=r&chat=c&view=tasks&mode=list&agent=coder");
    expect(placeHref(at(placeHref(p, "full")), "panel")).toBe("#/workspace?root=r&chat=c&tasks=1&mode=list&agent=coder");
  });
});

describe("Esc", () => {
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
    tasks: { node: createElement("div", { id: "tasks-node" }), docked, close: "#/workspace?root=r&chat=c" },
    children: createElement("main", null, "chat"),
  }));

  // Files stepping aside needs the wide layout (matchMedia), so the browser check covers it.
  test("docked: Tasks gets its own resizable split at its own default width", () => {
    const html = frame(true);
    expect(html).toMatch(/<div style="width:480px"[^>]*><div role="separator"[^>]*aria-label="Resize panel"[^>]*><\/div><div id="tasks-node"><\/div><\/div>/);
    expect(html).not.toContain('role="dialog" aria-label="Tasks"');
  });

  test("below 1100 px: a drawer over the chat with a backdrop that closes it", () => {
    const html = frame(false);
    expect(html).toContain('role="dialog" aria-label="Tasks"');
    expect(html).toContain('<a href="#/workspace?root=r&amp;chat=c" aria-label="Close tasks"');
  });

  test("the sidebar entry is a toggle button, not a link", () => {
    const root = { id: "/p", name: "p" };
    const html = renderToStaticMarkup(createElement(WorkspaceRail, { roots: [root], root, chatId: undefined, onNavigate: () => {}, recents: { live: [], past: [], loaded: true, more: false, loadMore: () => {} } } as unknown as Parameters<typeof WorkspaceRail>[0]));
    expect(html).toMatch(/<button type="button" aria-pressed="false"[^>]*>.*?Tasks<\/button>/);
    expect(html).not.toContain("view=tasks");
  });
});

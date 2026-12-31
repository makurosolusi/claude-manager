import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { TOASTER_ID } from "../src/web/components/toaster.tsx";
import { LazyTreeChats, ProjectsPane } from "../src/web/components/workspace.projects.tsx";
import { latestChats, LatestChats } from "../src/web/components/workspace.rail.latest.tsx";
import { LiveRow } from "../src/web/components/workspace.recents.tsx";
import { resetManagerRows } from "../src/web/lib/managers.list.store.ts";
import { stateOfRow } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { installTinyDom, markupOf, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

// T-1998 #241: every chat row under a project in the tree has the chat menu, for the chats of any project.

// test-only fixtures
const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const noop = () => {};
const mgr = (id: string, cwd: string, over: Partial<ManagerRow> = {}) =>
  ({ id, cwd, status: "waiting", exit: null, title: `Chat ${id}`, createdAt: ago(3), lastEventAt: ago(2), ...over }) as unknown as ManagerRow;
const roots = ["/p/api", "/p/web"].map((id) => ({ id, name: id.slice(3), path_display: id }));
const terminal = [{ sessionId: "t1", title: "In my terminal", cwd: "/p/web", status: "idle", workers: 0, lastTs: ago(1), kind: "session", mainAgent: null }] as never;

interface Node { childNodes: Node[]; textContent: string; getAttribute?: (k: string) => string | null }
type Props = Record<string, ((e: unknown) => void) | undefined> & { disabled?: boolean };
const propsOf = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as Props | undefined;
const all = (n: Node, hit: (x: Node) => boolean): Node[] => [...(hit(n) ? [n] : []), ...n.childNodes.flatMap((c) => all(c, hit))];
const byAttr = (box: HTMLElement, name: string, value?: string) => all(box as unknown as Node, (n) => { const v = n.getAttribute?.(name); return value === undefined ? v != null : v === value; });
const rowOf = (box: HTMLElement, chat: string) => byAttr(box, "data-tree-id", `chat:${chat}`)[0] as unknown as HTMLElement;
const entries = (box: HTMLElement, chat: string) => byAttr(rowOf(box, chat), "role", "menuitem").map((n) => n.getAttribute!("data-more"));
const wait = () => new Promise((done) => setTimeout(done, 40));

const restores: (() => void)[] = [];
const calls: { url: string; body: unknown }[] = [];
let failing = "";

beforeAll(async () => {
  restores.push(installTinyDom(), stubDialog());
  // Toasts land in the one shared region; here it is a box the test can read.
  const notices = tinyBox();
  const doc = document as unknown as { getElementById: (id: string) => HTMLElement | null };
  const byId = doc.getElementById;
  doc.getElementById = (id) => (id === TOASTER_ID ? notices : null);
  restores.push(() => { doc.getElementById = byId; });
  const saved = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (failing && String(url).includes(failing)) return Response.json({ error: "disk is full" }, { status: 500 });
    // `approvals`, `requests` and `closed`: the app keeps the inbox it read for the whole process, so later test files see this answer.
    return Response.json({ doc: emptySidebar(), etag: "e1", items: [], managers: [], roots: [], workers: [], approvals: [], requests: [], closed: [] });
  }) as never;
  globalThis.WebSocket = class { addEventListener() {} send() {} close() {} } as never;
  restores.push(() => Object.assign(globalThis, saved));
  await LazyTreeChats.preload();
});
afterAll(() => {
  for (const r of restores.reverse()) r();
  resetManagerRows(); // the store keeps its rows for the whole process; a later test file must start unread
});

async function pane(over: { managers?: ManagerRow[]; chatId?: string; editable?: boolean } = {}) {
  calls.length = 0;
  location.hash = "#/workspace?root=%2Fp%2Fapi";
  const box = tinyBox();
  const root: Root = createRoot(box);
  const changed: number[] = [];
  let managers = over.managers ?? [mgr("a1", "/p/api"), mgr("b1", "/p/web"), mgr("b2", "/p/web", { status: "working" })];
  const draw = () => flushSync(() => root.render(createElement(ProjectsPane, {
    roots, root: roots[0], chatId: over.chatId, managers, titleOf: (m: ManagerRow) => m.title ?? m.id, terminal, onNavigate: noop,
    onFolder: over.editable === false ? undefined : noop, onChanged: () => changed.push(1), children: () => null,
  } as never)));
  draw();
  await wait();
  for (const name of ["api", "web"]) {
    const count = byAttr(box, "aria-expanded", "false").map((n) => n.getAttribute!("aria-label") ?? "").find((l) => new RegExp(`^\\d+ chats? in ${name}, folded$`).test(l));
    if (count) flushSync(() => press(box, count));
  }
  await wait();
  return {
    box, changed,
    html: () => markupOf(box),
    redraw: (next: ManagerRow[]) => { managers = next; draw(); },
    pick: async (chat: string, label: string) => { flushSync(() => press(rowOf(box, chat), label)); await wait(); },
    close: async () => { flushSync(() => root.unmount()); await wait(); },
  };
}

describe("the chat rows of the tree", () => {
  test("a chat of another project than the open one has every action; a terminal chat has no ⋮", async () => {
    const p = await pane();
    expect(entries(p.box, "b1")).toEqual(["rename", "pin", "mark", "up", "down", "archive", "board", "details", "delete"]);
    expect(entries(p.box, "a1")).toEqual(["rename", "pin", "mark", "archive", "board", "details", "delete"]); // alone in its project: no place to move to
    const menu = byAttr(rowOf(p.box, "b1"), "role", "menu")[0]!;
    const roles = all(menu, (n) => ["menuitem", "separator"].includes(n.getAttribute?.("role") ?? "")).map((n) => n.getAttribute!("role"));
    expect(roles.slice(-2)).toEqual(["separator", "menuitem"]); // Delete stands alone under a line
    const mine = byAttr(p.box, "role", "treeitem").find((n) => n.getAttribute!("aria-label")?.startsWith("In my terminal")) as unknown as HTMLElement;
    expect(mine).toBeDefined();
    expect(byAttr(mine, "data-row-menu")).toHaveLength(0);
    await p.close();
  });

  test("a read-only dashboard has only the Work board and the details", async () => {
    const p = await pane({ editable: false });
    expect(entries(p.box, "b1")).toEqual(["board", "details"]);
    await p.close();
  });

  test("a working chat cannot be deleted and says why", async () => {
    const p = await pane();
    const del = byAttr(rowOf(p.box, "b2"), "data-more", "delete")[0]!;
    expect(propsOf(del)!.disabled).toBe(true);
    expect(del.textContent.length).toBeGreaterThan("Delete for good".length);
    await p.close();
  });

  test("nothing done on the ⋮ or in its menu reaches the row, and the arrows stay out of the tree", async () => {
    const p = await pane();
    const wrap = all(rowOf(p.box, "b1") as unknown as Node, (n) => !!propsOf(n)?.onToggle)[0]!;
    let stopped = 0;
    const e = { stopPropagation: () => { stopped++; } };
    propsOf(wrap)!.onClick!(e);
    propsOf(wrap)!.onKeyDown!({ ...e, key: "ArrowDown" });
    propsOf(wrap)!.onKeyDown!({ ...e, key: "Escape" });
    expect(stopped).toBe(2);
    await p.close();
  });

  test("rename puts the name box on the name line only: the row, its second line and its ⋮ stay; the new name shows at once and is saved", async () => {
    const p = await pane();
    const meta = () => byAttr(rowOf(p.box, "b1"), "data-slot", "meta")[0]?.textContent;
    const before = meta();
    expect(before).toBeTruthy();
    await p.pick("b1", "Rename");
    const input = byAttr(rowOf(p.box, "b1"), "aria-label", "Chat name")[0]!;
    expect(meta()).toBe(before);
    expect(byAttr(rowOf(p.box, "b1"), "data-row-menu")).toHaveLength(1);
    let stopped = 0;
    const e = { stopPropagation: () => { stopped++; } };
    propsOf(input)!.onClick!(e);
    propsOf(input)!.onKeyDown!({ ...e, key: "ArrowDown" });
    expect(stopped).toBe(2);
    flushSync(() => propsOf(input)!.onKeyDown!({ key: "Enter", currentTarget: { value: "Rilis" }, preventDefault: noop, stopPropagation: noop }));
    await wait();
    expect(calls.find((c) => c.url.endsWith("/b1/rename"))?.body).toEqual({ name: "Rilis" });
    expect(rowOf(p.box, "b1").textContent).toContain("Rilis");
    expect(p.changed.length).toBeGreaterThan(0);
    await p.close();
  });

  test("an empty name keeps the old one and saves nothing", async () => {
    const p = await pane();
    await p.pick("b1", "Rename");
    flushSync(() => propsOf(byAttr(p.box, "aria-label", "Chat name")[0]!)!.onKeyDown!({ key: "Enter", currentTarget: { value: "  " }, preventDefault: noop, stopPropagation: noop }));
    expect(rowOf(p.box, "b1").textContent).toContain("Chat b1");
    expect(calls.some((c) => c.url.includes("/rename"))).toBe(false);
    await p.close();
  });

  test("Escape in the name box keeps the old name and saves nothing", async () => {
    const p = await pane();
    await p.pick("b1", "Rename");
    flushSync(() => propsOf(byAttr(p.box, "aria-label", "Chat name")[0]!)!.onKeyDown!({ key: "Escape", currentTarget: { value: "Rilis" }, preventDefault: noop, stopPropagation: noop }));
    await wait();
    expect(byAttr(p.box, "aria-label", "Chat name")).toHaveLength(0);
    expect(rowOf(p.box, "b1").textContent).toContain("Chat b1");
    expect(calls.some((c) => c.url.includes("/rename"))).toBe(false);
    await p.close();
  });

  test("a failed rename brings the old name back and shows the reason", async () => {
    failing = "/rename";
    const p = await pane();
    await p.pick("b1", "Rename");
    flushSync(() => propsOf(byAttr(p.box, "aria-label", "Chat name")[0]!)!.onKeyDown!({ key: "Enter", currentTarget: { value: "Rilis" }, preventDefault: noop, stopPropagation: noop }));
    await wait();
    expect(p.html()).toContain("Could not rename the chat: disk is full");
    expect(rowOf(p.box, "b1").textContent).toContain("Chat b1");
    failing = "";
    await p.close();
  });

  test("archive acts on that chat, stays on the page, and Undo brings it back", async () => {
    const p = await pane({ chatId: "a1" });
    const here = location.hash;
    await p.pick("b1", "Archive");
    expect(calls.find((c) => c.url.endsWith("/chats/archive"))?.body).toEqual({ ids: ["b1"], open: [{ id: "b1", sessionId: "b1" }] });
    expect(location.hash).toBe(here);
    const notices = document.getElementById(TOASTER_ID)!; // the box set up in beforeAll
    expect(notices.textContent).toContain("Archived 1 chat.");
    calls.length = 0;
    flushSync(() => press(notices, "Undo"));
    await wait();
    expect(calls.some((c) => c.url.includes("archive") && JSON.stringify(c.body).includes("b1"))).toBe(true);
    await p.close();
  });

  test("archiving the chat on screen leaves to its project", async () => {
    const p = await pane({ chatId: "a1" });
    location.hash = "#/workspace?root=%2Fp%2Fapi&chat=a1";
    await p.pick("a1", "Archive");
    expect(location.hash).toBe("#/workspace?root=%2Fp%2Fapi");
    await p.close();
  });

  test("the rows do not reorder while a menu is open", async () => {
    const two = [mgr("b1", "/p/web", { createdAt: ago(5) }), mgr("b2", "/p/web", { createdAt: ago(4) })];
    const p = await pane({ managers: two });
    const order = () => byAttr(p.box, "role", "treeitem").map((n) => n.getAttribute!("data-tree-id")).filter((id) => id?.startsWith("chat:b"));
    const before = order();
    expect(before).toHaveLength(2);
    const wrap = () => all(rowOf(p.box, "b1") as unknown as Node, (n) => !!propsOf(n)?.onToggle)[0]!;
    flushSync(() => propsOf(wrap())!.onToggle!({ newState: "open" }));
    await wait();
    const newer = [two[0]!, two[1]!, mgr("b3", "/p/web", { createdAt: ago(1) })];
    p.redraw(newer);
    expect(order()).toEqual([...before, "chat:b3"]); // a new row waits at the end
    flushSync(() => propsOf(wrap())!.onToggle!({ newState: "closed" }));
    await wait();
    expect(order()[0]).toBe("chat:b3");
    await p.close();
  });

  test("the open chat's ⋮ shows without hover; another row's only on hover or focus", async () => {
    const p = await pane({ chatId: "b1" });
    const classes = (chat: string) => byAttr(rowOf(p.box, chat), "data-row-menu")[0]!.getAttribute!("class")!.split(" ");
    expect(classes("b1")).toContain("[@media(hover:hover)]:opacity-100");
    expect(classes("b1")).not.toContain("[@media(hover:hover)]:opacity-0");
    expect(classes("b2")).toContain("[@media(hover:hover)]:opacity-0");
    expect(classes("b2")).not.toContain("[@media(hover:hover)]:opacity-100");
    await p.close();
  });

  test("the open chat of the history list shows its ⋮ too", () => {
    const line = { id: "b1", title: "x".repeat(200), sessionId: "b1", at: ago(1), state: stateOfRow(mgr("b1", "/p/web")) } as never;
    const button = (current: boolean) => {
      const html = renderToStaticMarkup(createElement(LiveRow, { c: line, hint: "", href: "#", current, onNavigate: noop, select: { mode: false, on: false, pick: noop } }));
      expect(html).toContain("line-clamp-2");
      expect(html).toContain("pr-9");
      return /<button[^>]*data-row-menu[^>]*class="([^"]*)"/.exec(html)![1]!.split(" ");
    };
    expect(button(true)).not.toContain("[@media(hover:hover)]:opacity-0");
    expect(button(false)).toContain("[@media(hover:hover)]:opacity-0");
  });

  test("a Latest chats row keeps manager, project and time on one line, cutting the project first", () => {
    const long = [{ id: "/p/api", name: "a-very-long-project-name-".repeat(4), path_display: "/p/api" }];
    const html = renderToStaticMarkup(createElement(LatestChats, { chats: latestChats([mgr("a1", "/p/api")], long as never, undefined), titleOf: (m: ManagerRow) => m.title!, hrefOf: () => "#", onNavigate: noop }));
    expect(html).toContain("[&amp;_[data-slot=meta]]:flex-nowrap");
    expect(html).toMatch(/title="a-very-long[^"]*" class="[^"]*min-w-0[^"]*shrink-\[9999\]"/);
    expect(html).toMatch(/<span class="min-w-0 truncate">a-very-long/);
  });

  test("a Latest chats row has the same ⋮ as its row in the tree, and none before the tree is there", async () => {
    const managers = [mgr("a1", "/p/api"), mgr("b1", "/p/web")];
    const latest = createElement(LatestChats, { chats: latestChats(managers, roots as never, undefined), titleOf: (m: ManagerRow) => m.title!, hrefOf: () => "#", onNavigate: noop });
    expect(renderToStaticMarkup(latest)).not.toContain("data-row-menu");
    const p = await pane({ managers });
    const box = tinyBox();
    const root = createRoot(box);
    flushSync(() => root.render(latest));
    await wait();
    const row = (title: string) => all(box as unknown as Node, (n) => (n as { nodeName?: string }).nodeName === "LI" && n.textContent.includes(title))[0] as unknown as HTMLElement;
    const inLatest = byAttr(row("Chat b1"), "role", "menuitem").map((n) => n.getAttribute!("data-more"));
    expect(inLatest).toEqual(entries(p.box, "b1"));
    expect(inLatest.at(-1)).toBe("delete");
    flushSync(() => press(row("Chat b1"), "Rename"));
    flushSync(() => propsOf(byAttr(box, "aria-label", "Chat name")[0]!)!.onKeyDown!({ key: "Enter", currentTarget: { value: "Rilis" }, preventDefault: noop, stopPropagation: noop }));
    await wait();
    expect(calls.find((c) => c.url.endsWith("/b1/rename"))?.body).toEqual({ name: "Rilis" });
    expect(row("Rilis")).toBeDefined();
    flushSync(() => root.unmount());
    await p.close();
  });

  test("the busy manager's line of a folded project has the same ⋮", async () => {
    const busy = [mgr("b1", "/p/web", { status: "working", callName: "koala", animal: "kangaroo", agent: "manager" }), mgr("b2", "/p/web", { status: "working", callName: "rusa", animal: "kangaroo", agent: "manager" })];
    const box = tinyBox();
    const root = createRoot(box);
    flushSync(() => root.render(createElement(ProjectsPane, { roots, root: roots[0], managers: busy, titleOf: (m: ManagerRow) => m.title ?? m.id, onNavigate: noop, onFolder: noop, children: () => null } as never)));
    await wait();
    expect(entries(box, "b1")).toContain("archive");
    flushSync(() => root.unmount());
    await wait();
  });
});

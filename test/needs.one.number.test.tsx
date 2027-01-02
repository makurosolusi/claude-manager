import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement, type ComponentType } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";
import { forgetReads } from "../src/web/lib/api.client.ts";
import type { Board } from "../src/board/board.types.ts";
import type { NeedItem, NeedKind, NeedsView } from "../src/needs/needs.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { NeedsBadge } from "../src/web/components/needs.badge.tsx";
import { NavGroups } from "../src/web/components/shell.sidebar.tsx";
import { TasksView } from "../src/web/components/tasks.view.tsx";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import { ProjectsHeader } from "../src/web/components/workspace.projects.header.tsx";
import { NO_FILTERS, type AttentionItem } from "../src/web/lib/workspace.sidebar.model.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { getNeeds, subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { tabState, tabStatus, titleFor } from "../src/web/lib/tab.status.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

// T-1053 (B2, B3, X6): one number everywhere, and "All clear" only when that is known. Every reader is rendered over the same list.

// test-only fixtures
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const item = (kind: NeedKind, key: string, title: string): NeedItem => ({ key, keys: [key], kind, at: Date.now() - 60_000, managerId: "m1", taskId: null, title, tone: "warning", canSnooze: false });
const three = [item("question", "question:1", "Which colour?"), item("job", "job:a:r1", "Job failed: news"), item("crash", "crash:m1:5", "Stopped by an error")];
const view = (o: Partial<NeedsView> = {}): NeedsView => ({ at: Date.now(), count: o.items?.length ?? 0, items: [], later: 0, partial: [], closed: [], ...o });
// Work the old counts counted: a review, a stuck task and a question in the board's debt.
const board: Board = { managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], card: null, debt: [{ kind: "question", text: "waits on you: Bash" }], steps: [{ id: "T-1", text: "Pay", state: "review" }, { id: "T-2", text: "Ship", state: "blocked" }] };
const quiet: DockData = { run: { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] }, session: { usedPct: 38, costUsd: 0.42 }, board: { ...board, debt: [], steps: [] }, onOpenBoard: () => {} };
const tasks = { params: new URLSearchParams("view=tasks&scope=all"), root: { id: "/p", name: "proj", path_display: "/p" }, recents: { live: [], past: [], loaded: true, more: false, loadMore: () => {} }, readOnly: false };
const html = <P,>(c: ComponentType<P>, props: P) => renderToStaticMarkup(createElement(c as ComponentType<object>, props as object));
const text = (s: string) => s.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const dock = (d: Partial<DockData> = {}) => text(html(ChatDock, { docked: true, ...quiet, ...d }));

let stop = () => {};
beforeAll(() => LazyDockCards.preload());
afterEach(() => { stop(); closeManagersSocket(); });
/** The page's store holding `v`; `up` false: the live connection is down. */
async function shows(v: NeedsView | Error, up = true) {
  const socket = { you: up ? "loopback#1" : null, on: () => () => {} } as unknown as ManagersSocket;
  stop = subscribeNeeds(socket, () => {}, {
    fetch: async () => { if (v instanceof Error) throw v; return v; }, readOnly: () => false,
    doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear: () => {} },
  });
  await new Promise((r) => setImmediate(r));
}

test("bell, sidebar, tab title, Tasks and Overview say the same number, whatever else is unread or open", async () => {
  await shows(view({ items: three }));
  expect(html(NeedsBadge, {})).toContain('aria-label="3 waiting for you"');
  expect(html(NavGroups, { path: "/memory", range: "7d" as never })).toContain('aria-label="3 waiting for you"');
  expect(text(html(TasksView, tasks))).toContain("Needs you (3)");
  const over = dock({ board });
  expect(over).toContain("Needs you 3");
  expect(html(ChatDock, { docked: true, ...quiet })).toContain(">, 3 things waiting for you<");
  for (const i of three) expect(over).toContain(i.title);
  const working = [{ id: "m1", status: "needs_you", createdAt: "", lastEventAt: null }] as unknown as ManagerRow[];
  const tab = tabStatus(tabState(getNeeds(), working, 2));
  expect(tab).toMatchObject({ mode: "needs", count: 3 });
  expect(titleFor(tab, "cm")).toBe("(2) ! 3 need you · cm");
});

describe("the bell above the projects", () => {
  const unread = [{ kind: "unread", chat: "c1", title: "Prices", project: "shop", at: null }] as unknown as AttentionItem[];
  const header = (attention: AttentionItem[]) => html(ProjectsHeader, { attention, filters: NO_FILTERS, sort: "manual", groups: [], editable: true, onFilters() {}, onSort() {}, onOpenItem() {}, onNewGroup() {}, onNavigate() {} });
  const bell = (attention: AttentionItem[]) => /<button[^>]*aria-keyshortcuts="Alt\+N".*?<\/button>/.exec(header(attention))![0];
  test("its menu names what the number counts, also when no chat asks, then the finished chats, then the way to all", async () => {
    await shows(view({ items: three }));
    const menu = /<div role="menu" aria-label="Attention".*?<\/div>(.*?)<\/div>/.exec(header(unread))!;
    for (const i of three) expect(menu[0]).toContain(i.title);
    expect(menu[0].match(/role="menuitem"/g)).toHaveLength(three.length + 1);
    expect(menu[0]).toContain("Prices");
    expect(menu[1]).toContain("See all 3 that need you");
    stop();
    await shows(view());
    expect(header([])).toContain("Nothing needs you right now.");
    stop();
    await shows(new Error("down"));
    expect(header([])).toContain("What waits for you is not known right now.");
  });
  test("says the same number; chats that only finished add none", async () => {
    await shows(view({ items: three }));
    expect(bell(unread)).toContain('aria-label="Needs you: 3, 1 finished chat"');
    expect(text(bell(unread)).trim()).toBe("3");
    expect(bell(unread)).toContain("lucide-circle-question-mark");
    expect(bell(unread)).not.toContain("lucide-bell");
    stop();
    await shows(view());
    expect(bell(unread)).toContain('aria-label="Needs you: nothing, 1 finished chat"');
    expect(text(bell(unread)).trim()).toBe("");
    expect(bell([])).toContain('aria-label="Needs you: nothing"');
  });
});

test("at zero there is no badge, no card and no number", async () => {
  await shows(view());
  expect(html(NeedsBadge, {})).toBe("");
  expect(html(ChatDock, { docked: true, ...quiet })).not.toContain('id="dock-needs"');
  expect(text(html(TasksView, tasks))).not.toContain("Needs you (");
  expect(titleFor(tabStatus(tabState(getNeeds(), [], 0)), "cm")).toBe("cm");
});

describe("All clear is said only when it is known", () => {
  // Drawn in a page, not to a string: calm needs the reminders read, which a server render never does.
  /** The Overview's words once it is drawn and the reminders are read (there are none). */
  async function drawn(d: Partial<DockData> = {}): Promise<string> {
    const restore = installTinyDom();
    const real = globalThis.fetch;
    forgetReads();
    globalThis.fetch = ((url: string) => (String(url).includes("reminders") ? Promise.resolve(Response.json({ items: [] })) : new Promise<Response>(() => {}))) as unknown as typeof fetch;
    const box = tinyBox();
    const root = createRoot(box);
    try {
      flushSync(() => root.render(createElement(ChatDock, { docked: true, ...quiet, ...d })));
      await Bun.sleep(50);
      return text(markupOf(box));
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(20); // React's own scheduled work needs the page
      globalThis.fetch = real;
      restore();
      forgetReads();
    }
  }
  const at = new Date(2026, 11, 23, 14, 2).getTime();
  test("a fresh, whole, empty list says so", async () => {
    await shows(view());
    expect(await drawn()).toContain("All calm");
  });
  test("a task of the team, or one step waiting, never makes it a lie: something waits", async () => {
    await shows(view({ items: three.slice(0, 1) }));
    for (const b of [board, quiet.board]) expect(await drawn({ board: b })).not.toContain("All calm");
  });
  test("a source that could not be read is named", async () => {
    await shows(view({ partial: ["job", "friend"] }));
    const page = await drawn();
    expect(page).not.toContain("All calm");
    expect(page).toContain("Couldn't check jobs and friends' requests");
  });
  test("an old list with something waiting says since when", async () => {
    await shows(view({ at, items: three.slice(0, 1) }), false);
    const page = await drawn();
    expect(page).not.toContain("All calm");
    expect(page).toContain("as of 14:02");
  });
  test("an old empty list that was read well stays calm when only the live connection drops", async () => {
    await shows(view({ at }), false);
    const page = await drawn();
    expect(page).toContain("All calm, nothing needs you");
    expect(page).not.toContain("Couldn't check");
    expect(page).not.toContain("as of 14:02");
  });
  test("a list that was never read says that, and an open board with nothing in it does not fill in for it", async () => {
    await shows(new Error("host is down"));
    const page = await drawn();
    expect(page).not.toContain("All calm");
    expect(page).toContain("Couldn't check what waits");
  });
});

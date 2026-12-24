import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NeedItem, NeedsView } from "../src/needs/needs.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { TasksView } from "../src/web/components/tasks.view.tsx";
import { subscribeManagerRows } from "../src/web/lib/managers.list.store.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { ofProject } from "../src/web/lib/need.origin.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { setCurrentLang } from "../src/lang/lang.ts";

// T-1319: the Tasks page of one project lists only what waits in that project.

// test-only fixtures
const row = (id: string, cwd: string) => ({ id, cwd, projectKey: cwd.replace(/[^a-zA-Z0-9]/g, "-"), agent: "manager", status: "waiting", createdAt: "2026-12-25T00:00:00Z" }) as unknown as ManagerRow;
const rows = [row("here", "/work/shop"), row("sub", "/work/shop"), row("there", "/work/blog")];
const item = (n: number, managerId: string | null, title: string, taskId: number | null = null): NeedItem =>
  ({ key: `question:${n}`, keys: [`question:${n}`], kind: "question", at: Date.now() - 60_000, managerId, taskId, title, tone: "warning", canSnooze: false, recommend: "yes" });
const mine = [item(1, "here", "Own first?"), item(2, "sub", "Own second?")];
const other = [item(3, "there", "Blog asks?"), item(4, null, "Nobody's?")];
const props = (query = "view=tasks") => ({ params: new URLSearchParams(query), root: { id: "/work/shop", name: "shop", path_display: "/work/shop" }, recents: { live: [], past: [], loaded: true, more: false, loadMore: () => {} }, readOnly: false });

const stops: (() => void)[] = [];
afterEach(() => { stops.splice(0).forEach((s) => s()); closeManagersSocket(); setCurrentLang("en"); });
async function page(items: NeedItem[], query?: string): Promise<{ html: string; text: string }> {
  const socket = { you: "loopback#1", on: () => () => {} } as unknown as ManagersSocket;
  const doc = { visibilityState: "visible" as const, addEventListener() {}, removeEventListener() {} };
  const timers = { set: () => 0, clear: () => {} };
  const view: NeedsView = { at: Date.now(), count: items.length, items, later: 0, partial: [], closed: [] };
  stops.push(subscribeNeeds(socket, () => {}, { fetch: async () => view, readOnly: () => false, doc, timers }));
  stops.push(subscribeManagerRows(socket, () => {}, { fetchRows: async () => rows, doc, timers }));
  await new Promise((r) => setImmediate(r));
  const html = renderToStaticMarkup(createElement(TasksView, props(query)));
  return { html, text: html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ") };
}

describe("one project", () => {
  test("lists its own only, in the host's order, and counts them everywhere", async () => {
    const { html, text } = await page([other[0]!, ...mine, other[1]!, item(5, "here", "Own third?"), item(6, "here", "Own fourth?")]);
    expect(text).toContain("Own first?");
    expect(text.indexOf("Own first?")).toBeLessThan(text.indexOf("Own second?"));
    expect(text).not.toContain("Blog asks?");
    expect(text).not.toContain("Nobody's?");
    expect(text).toContain("Needs you (4)");
    expect(text).toContain("Needs you 4");
    expect(text).toContain("See all 4");
    expect(text).toContain("Yes to all (4)");
    expect(text).toContain("2 more wait in other projects");
    expect(html).toMatch(/<a href="#\/managers\/needs-you" class="[^"]*max-sm:min-h-11[^"]*">2 more wait/);
  });
  test("with nothing of its own it says what waits elsewhere", async () => {
    const { text } = await page([other[0]!]);
    expect(text).toContain("1 more waits in other projects");
    expect(text).not.toContain("Blog asks?");
    expect(text).not.toContain("Needs you (");
    expect(text).not.toContain("Yes to all");
  });
  test("says it in Indonesian", async () => {
    setCurrentLang("id");
    expect((await page(other)).text).toContain("2 lagi menunggu di proyek lain");
  });
  test("all projects chosen: everything, no line", async () => {
    const { text } = await page([...mine, ...other], "view=tasks&tab=needs&scope=all");
    for (const i of [...mine, ...other]) expect(text).toContain(i.title);
    expect(text).toContain("Needs you (4)");
    expect(text).not.toContain("other projects");
  });
});

test("an item without a listed manager goes by its task; a renamed folder by the chat in it", () => {
  const items = [item(1, null, "parked here", 7), item(2, "gone", "parked elsewhere", 8), item(3, "there", "their manager, listed task", 7)];
  expect(ofProject(items, rows, { root: "/work/shop", tasks: new Set([7]) }).map((i) => i.title)).toEqual(["parked here"]);
  const masked = [{ ...row("here", "/work/shop"), cwd: "[path 1a2b3c4d]" }];
  expect(ofProject(mine.slice(0, 1), masked, { root: "[path 1a2b3c4d]", tasks: new Set() })).toHaveLength(1);
});

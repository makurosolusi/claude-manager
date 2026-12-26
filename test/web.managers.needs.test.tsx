// The Managers page shows everything its "Needs you" number counts, with the shared row and its button.
import { afterEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NeedItem, NeedsView } from "../src/needs/needs.types.ts";
import { ManagersView, type ManagersViewState } from "../src/web/components/managers.view.tsx";
import { subscribeManagerRows } from "../src/web/lib/managers.list.store.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

const stops: (() => void)[] = [];
afterEach(() => { stops.splice(0).forEach((stop) => stop()); closeManagersSocket(); });

const socket = { you: "loopback#1", on: () => () => {} } as unknown as ManagersSocket;
const doc = { visibilityState: "visible" as const, addEventListener() {}, removeEventListener() {} };
const timers = { set: () => 0, clear: () => {} };
const noop = () => {};

async function page(items: NeedItem[], over: Partial<ManagersViewState["live"]> = {}) {
  const view: NeedsView = { at: Date.now(), count: items.length, items, partial: [], later: 0, closed: [], laterItems: [] };
  stops.push(subscribeNeeds(socket, noop, { fetch: async () => view, readOnly: () => false, doc, timers }));
  stops.push(subscribeManagerRows(socket, noop, { fetchRows: async () => [{ id: "m1", cwd: "/w/shop", status: "exited", name: "Shop" }] as never, doc, timers }));
  await new Promise((r) => setImmediate(r));
  return renderToStaticMarkup(createElement(ManagersView, {
    live: { data: { managers: [], others: [], max: 3 }, error: undefined, loading: false, connected: true, summaries: {}, health: {}, reload: noop, ...over },
    canWrite: true, readOnly: false, hostBusy: false, busyId: null, otherFail: null, onStartHost: noop, onNew: noop, onContinue: noop,
  }));
}

const failed: NeedItem = { key: "crash:m1:1", keys: ["crash:m1:1"], kind: "crash", at: Date.now(), managerId: "m1", taskId: null, title: "Stopped by an error", detail: "Claude stopped unexpectedly.", tone: "danger", canSnooze: false };

test("a chat stopped by an error is listed with its reason and Resume", async () => {
  const html = await page([failed]);
  expect(html).toContain("Stopped by an error");
  expect(html).toContain("Claude stopped unexpectedly.");
  expect(html).toContain(">Resume</button>");
});

test("the item stays in sight while the managers cannot be read", async () => {
  const html = await page([failed], { data: undefined, error: new Error("boom") });
  expect(html).toContain("Stopped by an error");
});

test("nothing counted, no list", async () => {
  expect(await page([])).not.toContain('aria-label="Needs you"');
});

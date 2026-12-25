import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { NeedItem, NeedsView } from "../src/needs/needs.types.ts";
import { useNeedsCard } from "../src/web/components/needs.list.tsx";
import { NeedRowView } from "../src/web/components/needs.row.tsx";
import { CardPageSize } from "../src/web/components/pager.tsx";
import { JourneyTimeline } from "../src/web/components/workspace.journey.timeline.tsx";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1500: the other lists inside cards turn pages too; elsewhere they show whole.

let restore: () => void;
let root: Root | null = null;
let stop = () => {};
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
afterEach(() => { flushSync(() => root?.unmount()); root = null; stop(); closeManagersSocket(); });

const twelve = <T,>(of: (n: number) => T) => Array.from({ length: 12 }, (_, i) => of(i + 1));
const name = (word: string, n: number) => `${word}-${String(n).padStart(2, "0")}`;

function mount(node: React.ReactNode) {
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(node));
  const shown = (word: string) => [...new Set([...box.textContent!.matchAll(new RegExp(`${word}-(\\d\\d)`, "g"))].map((m) => Number(m[1])))];
  return { box, shown };
}

test("the Needs card pages what was closed by itself and what was put off", async () => {
  const view: NeedsView = {
    at: Date.now(), count: 0, items: [], partial: [], later: 12,
    closed: twelve((n) => ({ batch: `b${n}`, tasks: [{ id: n, title: name("closed", n) }] })) as NeedsView["closed"],
    laterItems: twelve((n) => ({ key: `question:${n}`, keys: [`question:${n}`], kind: "question", title: name("off", n), until: Date.now() + 3_600_000 })) as unknown as NeedsView["laterItems"],
  };
  stop = subscribeNeeds({ you: "loopback#1", on: () => () => {} } as unknown as ManagersSocket, () => {}, {
    fetch: async () => view, readOnly: () => false,
    doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear: () => {} },
  });
  await new Promise((r) => setImmediate(r));
  const Card = () => <>{useNeedsCard({}).body}</>;
  const p = mount(<Card />);
  expect(p.shown("closed")).toEqual([1, 2, 3, 4]);
  flushSync(() => press(p.box, "12 later"));
  expect(p.shown("off")).toEqual([1, 2, 3, 4]);
  expect(p.box.textContent!.match(/1–4 of 12/g)).toHaveLength(2);
});

test("in a card all events come in pages; elsewhere all at once", () => {
  const events = twelve((n) => ({ at: Date.now() - n, text: name("event", n), tone: "info" as const }));
  const view = <JourneyTimeline events={events} now={Date.now()} hidePaths all onToggleAll={() => {}} />;
  const p = mount(<CardPageSize value={5}>{view}</CardPageSize>);
  expect(p.shown("event")).toEqual([1, 2, 3, 4, 5]);
  flushSync(() => press(p.box, "Next page"));
  expect(p.shown("event")).toEqual([6, 7, 8, 9, 10]);
  flushSync(() => root!.render(view));
  expect(p.shown("event")).toHaveLength(12);
});

test("in a card the tasks of a batch come in pages", () => {
  const item: NeedItem = { key: "question:1", keys: ["question:1"], kind: "question", at: Date.now(), managerId: null, taskId: null, title: "Finished.", tone: "warning", canSnooze: false };
  const actions = { busy: new Set<string>(), act() {}, answerAll() {}, later() {}, back() {}, undoClosed() {}, said: [] };
  const row = { item, buttons: [], tasks: twelve((n) => ({ id: n, title: name("task", n) })) };
  const view = <ul><NeedRowView {...({ row, now: Date.now(), readOnly: true, actions, requests: [] } as never as React.ComponentProps<typeof NeedRowView>)} /></ul>;
  const p = mount(<CardPageSize value={4}>{view}</CardPageSize>);
  expect(p.shown("task")).toEqual([1, 2, 3, 4]);
  flushSync(() => press(p.box, "Next page"));
  expect(p.shown("task")).toEqual([5, 6, 7, 8]);
});

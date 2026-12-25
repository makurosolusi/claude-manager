import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { SinceView } from "../src/since/since.types.ts";
import { ContactRows } from "../src/web/components/workspace.dock.contacts.tsx";
import { Elsewhere } from "../src/web/components/workspace.dock.elsewhere.tsx";
import { RulesView } from "../src/web/components/workspace.dock.rules.tsx";
import { SinceLines } from "../src/web/components/workspace.dock.since.tsx";
import type { PeerContact, PeerManager } from "../src/web/lib/peers.client.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1500: the folded and contact lists of the cards turn pages too.

let restore: () => void;
let root: Root;
let box: HTMLElement;
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
beforeEach(() => { box = tinyBox(); root = createRoot(box); });
afterEach(() => flushSync(() => root.unmount()));

const twelve = <T,>(make: (n: number) => T): T[] => Array.from({ length: 12 }, (_, i) => make(i + 1));
const name = (n: number) => `item-${String(n).padStart(2, "0")}`;
const rows = () => [...new Set([...(box.textContent ?? "").matchAll(/item-(\d\d)/gi)].map((m) => Number(m[1])))];
const draw = (card: ReactNode) => flushSync(() => root.render(card));
function pages(card: ReactNode) {
  draw(card);
  expect(rows()).toEqual([1, 2, 3, 4, 5]);
  expect(box.textContent).toContain("1–5 of 12");
  flushSync(() => press(box, "Next page"));
  expect(rows()).toEqual([6, 7, 8, 9, 10]);
}

const contact = (n: number, over: Partial<PeerContact> = {}): PeerContact => ({
  deviceId: `d${n}`, tag: "A1B2", name: name(n), trust: "contact", blocked: false, lastSeen: 1, online: true, state: "active", via: null,
  perms: { directory: true, call: false, projects: null }, projects: [], ...over,
});
const contactRows = (contacts: PeerContact[]) => <ContactRows contacts={contacts} now={10 ** 12} busy={false} onAct={() => {}} />;

test("contacts show 5 of 12 and the next page shows others", () => {
  pages(contactRows(twelve((n) => contact(n))));
});

test("\"others\" turns to where they begin", () => {
  draw(contactRows(twelve((n) => contact(n, n > 7 ? { online: false, lastSeen: null } : {}))));
  expect(box.textContent).toContain("1–5 of 7");
  flushSync(() => press(box, "5 others"));
  expect(rows()).toEqual([6, 7, 8, 9, 10]);
  expect(box.textContent).toContain("6–10 of 12");
});

test("a contact's managers: 3, then all of them in pages", () => {
  const managers = twelve((n) => ({ handle: `h${n}`, address: "a", label: name(n), name: null, status: "idle", task: null }) as PeerManager);
  draw(contactRows([contact(99, { name: "peer", projects: [{ project: "site", managers }] })]));
  expect(rows()).toEqual([1, 2, 3]);
  flushSync(() => press(box, "9 more"));
  expect(rows()).toEqual([1, 2, 3, 4, 5]);
  flushSync(() => press(box, "Next page"));
  expect(rows()).toEqual([6, 7, 8, 9, 10]);
});

test("other projects show 5 of 12 and the next page shows others", () => {
  pages(<Elsewhere rows={twelve((n) => ({ id: `m${n}`, call: name(n), project: "p", waits: false, helpers: 0 }))} />);
});

test("rules show 5 of 12 and the next page shows others", () => {
  pages(<RulesView rules={twelve((n) => ({ id: `r${n}`, text: name(n) }))} />);
});

const view = (over: Partial<SinceView>): SinceView => ({ span: { from: 0, to: 1 }, finished: { count: 0, items: [] }, stuck: { count: 0, items: [] }, newNeeds: 0, cost: null, ...over });
const lines = (v: SinceView) => <SinceLines view={v} now={1} onOpen={() => {}} />;
/** The closed line's title names every task; only the rows count here. */
const listed = () => [...box.textContent!.matchAll(/item-(\d\d)p/g)].map((m) => Number(m[1]));

test("finished tasks show 5 of 12, the next page others, and what is not listed stays linked", () => {
  draw(lines(view({ finished: { count: 15, items: twelve((n) => ({ taskId: n, title: name(n), project: "p" })) } })));
  expect(listed()).toEqual([1, 2, 3, 4, 5]);
  expect(box.textContent).toContain("3 more on the Tasks page");
  flushSync(() => press(box, "Next page"));
  expect(listed()).toEqual([6, 7, 8, 9, 10]);
  expect(box.textContent).toContain("3 more on the Tasks page");
});

test("costs show 5 of 12 projects and the next page shows others", () => {
  pages(lines(view({ cost: { usd: 12, about: false, items: twelve((n) => ({ project: name(n), usd: 1 })) } })));
});

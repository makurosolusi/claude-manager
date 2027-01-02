// The right panel's cards are downloaded after the first load (workspace.dock.frame.tsx): what stands there until they come, and that a
// card asked for before then is still brought up. Each test draws a fresh copy of the frame: another file may have loaded the shared one.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type * as Frame from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { DOCK_ID, type DockAsk } from "../src/web/lib/workspace.layout.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const data: DockData = {
  run: { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true }, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { usedPct: 38, costUsd: 0.42 }, board: null, onOpenBoard: () => {},
};

let copies = 0;
const freshFrame = async () => (await import(`../src/web/components/workspace.dock.frame.tsx?copy=${++copies}`)) as typeof Frame;

const undo: (() => void)[] = [];
let box: HTMLElement;
let root: Root | null = null;
let focused: Element[] = [];

const all = (n: Node): Element[] => [...n.childNodes].flatMap((c) => (c.nodeType === 1 ? [c as Element, ...all(c)] : []));
const byId = (id: string) => all(box).find((el) => el.getAttribute("id") === id) ?? null;

beforeAll(() => {
  undo.push(installTinyDom());
  const set = (o: object, n: string, value: unknown) => {
    const was = Object.getOwnPropertyDescriptor(o, n);
    Object.defineProperty(o, n, { configurable: true, writable: true, value });
    undo.push(() => { if (was) Object.defineProperty(o, n, was); else Reflect.deleteProperty(o, n); });
  };
  const proto = Object.getPrototypeOf(tinyBox()) as object;
  set(proto, "focus", function (this: Element) { focused.push(this); });
  set(proto, "scrollIntoView", () => {});
  set(proto, "classList", { add() {}, remove() {}, toggle() {}, contains: () => false });
  set(proto, "querySelector", function (this: Element, what: string) { return what === "summary" ? all(this).find((el) => el.nodeName === "SUMMARY") ?? null : null; });
  set(document, "getElementById", byId);
  set(globalThis, "HTMLDetailsElement", class { static [Symbol.hasInstance](x: Node) { return x.nodeName === "DETAILS"; } });
  set(globalThis, "fetch", () => new Promise(() => {})); // the reads stay out: only the code's arrival matters here
});
afterEach(async () => {
  flushSync(() => root?.unmount());
  root = null;
  focused = [];
  await Bun.sleep(20); // React still looks at `window` once after the last unmount
});
afterAll(() => {
  resetStore();
  closeManagersSocket();
  for (const fn of undo.reverse()) fn();
});

test("before the cards' code is there the column has its place and width, and a card asked for meanwhile is opened once it is", async () => {
  const { ChatDock, LazyDockCards } = await freshFrame();
  let done = 0;
  function Page() {
    const [ask, setAsk] = useState<DockAsk | null>({ card: "notes", link: true });
    return <ChatDock docked {...data} focus={ask} onFocused={useCallback(() => { done++; setAsk(null); }, [])} />;
  }
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(<Page />));
  const column = byId(DOCK_ID)!;
  const frame = column.parentNode as HTMLElement;
  const place = () => ({ width: frame.style.width, most: frame.style.maxWidth, frame: frame.getAttribute("class"), column: column.getAttribute("class"), parts: frame.childNodes.length });
  const before = place();
  expect(before).toMatchObject({ width: "340px", most: "calc(100% - 500px)", parts: 2 });
  expect(box.textContent).toBe(""); // no "Loading…"
  expect(column.childNodes.length).toBe(0);
  expect(done).toBe(0);

  await LazyDockCards.preload();
  for (const end = Date.now() + 3_000; !done && Date.now() < end; ) await Bun.sleep(5);
  const card = byId("dock-notes")!;
  expect(card.hasAttribute("open")).toBe(true);
  expect(focused.at(-1)?.parentNode).toBe(card);
  expect(byId(DOCK_ID)).toBe(column);
  expect(place()).toEqual(before);
  await Bun.sleep(40);
  expect(done).toBe(1);
});

test("the drawer loads the cards itself and they fill its plain body", async () => {
  const { ChatDock } = await freshFrame();
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(<ChatDock docked={false} {...data} />));
  expect(markupOf(box)).toBe(`<DIV class="flex flex-col gap-3 p-4" id="${DOCK_ID}"></>`);
  for (const end = Date.now() + 3_000; !byId("dock-notes") && Date.now() < end; ) await Bun.sleep(5);
  expect(byId("dock-notes")).not.toBeNull();
  expect(all(box).some((el) => el.getAttribute("role") === "separator")).toBe(false);
});

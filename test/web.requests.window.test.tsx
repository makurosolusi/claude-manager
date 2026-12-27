import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { dayOf, requestsState, resetRequests, setRequestsMode, takePage } from "../src/web/lib/requests.store.ts";
import { installTinyDom, press, pressOpener, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

// T-1770: a request opens in a window.

const NOW = Date.now();
const today = dayOf(NOW);
const row = (n: number): RequestRow => ({
  key: `T:${n}`, id: n, managerId: "m1", chatOpen: true, title: `request number ${n}`, label: null, state: "checking", status: "review", yourCheck: true,
  askedAt: NOW, updatedAt: NOW, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null,
});

const realFetch = globalThis.fetch;
let restore = () => {};
let unstub = () => {};
let root: Root | null = null;
let box: HTMLElement;
const sent: unknown[] = [];
beforeAll(() => { restore = installTinyDom(); unstub = stubDialog(); });
afterAll(async () => { await Bun.sleep(20); unstub(); restore(); });
beforeEach(async () => {
  setRequestsMode("date");
  sent.length = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/session")) return Response.json({ token: "tok", write: true }); // test-only token
    if (url.endsWith("/decide")) {
      sent.push(JSON.parse(String(init!.body)));
      return Response.json({ task: { id: 1, status: "todo" }, decision: null, finishing: 0 });
    }
    return Response.json({ messages: [], journey: { steps: [], events: [], waiting: [] }, days: [{ day: today, rows: [row(1), row(2)], talks: [] }], next: null });
  }) as unknown as typeof fetch;
  takePage("/p", { days: [{ day: today, rows: [row(1), row(2)], talks: [] }], next: null }, today);
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(<RequestsView project="/p" hidePaths readOnly={false} />));
  await settle(); // the buttons come once the session says he may write
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  resetRequests(); resetSession(); globalThis.fetch = realFetch;
});

const settle = async () => { await Bun.sleep(20); flushSync(() => {}); };
type Node = { nodeName: string; textContent: string; childNodes: Node[] };
const all = (n: Node, name: string): Node[] => [...(n.nodeName === name ? [n] : []), ...n.childNodes.flatMap((c) => all(c, name))];
const find = (name: string) => all(box as unknown as Node, name);
const props = <T,>(n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as T;
const inWindow = () => find("DIALOG")[0]!.textContent;
const type = (text: string) => flushSync(() => props<{ onChange: (e: object) => void }>(find("TEXTAREA")[0]!).onChange({ target: { value: text } }));
const submit = () => props<{ onSubmit: (e: object) => void }>(find("FORM")[0]!).onSubmit({ preventDefault() {}, currentTarget: {} });

test("a click opens the window and the list stays as it was; Previous and Next walk it", async () => {
  const list = () => find("UL").map((u) => u.textContent).join("|");
  const before = list();
  flushSync(() => pressOpener(box, "request number 1"));
  await settle();
  expect(list()).toBe(before);
  expect(inWindow()).toContain("request number 1");
  expect(inWindow()).toContain("1 of 2");
  flushSync(() => press(box, "Next"));
  await settle();
  expect(inWindow()).toContain("request number 2");
  expect(inWindow()).toContain("2 of 2");
});

test("its line counts what he asked for as the row does, else the steps, else nothing", async () => {
  await open();
  const shown = async (over: Partial<RequestRow>) => {
    flushSync(() => takePage("/p", { days: [{ day: today, rows: [{ ...row(1), ...over }], talks: [] }], next: null }, today));
    await settle();
    return inWindow();
  };
  expect(await shown({ done: 3, total: 7, wishes: { done: 2, total: 4 } })).toContain("2 of 4 done");
  expect(inWindow()).not.toContain("3 of 7");
  expect(await shown({ done: 3, total: 7 })).toContain("3 of 7 steps");
  expect(inWindow()).not.toContain("steps steps");
  expect(await shown({})).not.toMatch(/ steps| of \d+ done/);
  setCurrentLang("id");
  try {
    expect(await shown({ done: 1, total: 3 })).toContain("1 dari 3 langkah");
    expect(inWindow()).not.toContain("langkah langkah");
  } finally {
    setCurrentLang("en");
  }
});

const key = (name: string) => flushSync(() => props<{ onKeyDown: (e: object) => void }>(find("DIALOG")[0]!).onKeyDown({ key: name, target: {}, preventDefault() {} }));
const open = async () => { flushSync(() => pressOpener(box, "request number 1")); await settle(); };
/** Presses a button of the window as a first click would. */
const click = (label: string) => {
  const button = all(find("DIALOG")[0]!, "BUTTON").find((b) => b.textContent === label)!;
  flushSync(() => props<{ onClick: (e: object) => void }>(button).onClick({ detail: 1, currentTarget: {} }));
};

test("the arrow keys walk the list", async () => {
  await open();
  key("ArrowRight");
  await settle();
  expect(inWindow()).toContain("2 of 2");
  key("ArrowLeft");
  await settle();
  expect(inWindow()).toContain("1 of 2");
});

test("the window stays on its row when the row moves to another section", async () => {
  await open();
  const moved: RequestRow = { ...row(1), state: "done", status: "done", closedAt: NOW };
  flushSync(() => takePage("/p", { days: [{ day: today, rows: [row(2), moved], talks: [] }], next: null }, today));
  await settle();
  expect(inWindow()).toContain("request number 1");
  expect(inWindow()).not.toContain("request number 2");
  expect(inWindow()).toContain("1 of 2"); // the walk is the list he came from
});

test("Undo calls the undo and its line loses the button", async () => {
  await open();
  click("Not right yet");
  type("the footer is missing");
  submit();
  await settle();
  sent.length = 0;
  click("Undo");
  await settle();
  expect(sent).toHaveLength(1);
  expect(all(find("DIALOG")[0]!, "BUTTON").map((b) => b.textContent)).not.toContain("Undo");
});

test("closing gives the focus back to the row", async () => {
  type El = Node & { getAttribute?: (k: string) => string | null; focus?: () => void };
  const nodes = (n: El): El[] => [n, ...n.childNodes.flatMap((c) => nodes(c as El))];
  const rowOpener = (key: string) => nodes(nodes(box as unknown as El).find((n) => n.getAttribute?.("data-row") === key)!).find((n) => n.getAttribute?.("aria-haspopup") === "dialog")!;
  // The tiny page has no selectors: the list answers the one the window asks with.
  const proto = Object.getPrototypeOf(box) as { querySelector: (s: string) => unknown };
  const real = proto.querySelector;
  proto.querySelector = (s: string) => { const key = /^\[data-row="([^"]+)"\]/.exec(s)?.[1]; return key ? rowOpener(key) : null; };
  const focused: string[] = [];
  try {
    await open();
    flushSync(() => press(box, "Next"));
    await settle();
    rowOpener("T:2").focus = () => focused.push("T:2");
    flushSync(() => press(box, "Close"));
    expect(focused).toEqual(["T:2"]); // the row it was showing, not the one first opened
  } finally { proto.querySelector = real; }
});

test("a click beside the window closes it, but not while something is typed", async () => {
  const beside = () => {
    const dialog = find("DIALOG")[0]!;
    const on = props<{ onMouseDown: (e: object) => void; onClick: (e: object) => void }>(dialog);
    flushSync(() => { on.onMouseDown({ target: dialog }); on.onClick({ target: dialog }); });
  };
  await open();
  click("Not right yet");
  type("half a sentence");
  beside();
  expect(inWindow()).toContain("request number 1");
  type("");
  beside();
  expect(inWindow()).toBe("");
});

test("Not right yet asks what is wrong, keeps it over a close, sends it and says so with Undo", async () => {
  flushSync(() => pressOpener(box, "request number 1"));
  await settle();
  // A decision takes only a first click, so the event says which click it is.
  const button = all(find("DIALOG")[0]!, "BUTTON").find((b) => b.textContent === "Not right yet")!;
  flushSync(() => props<{ onClick: (e: object) => void }>(button).onClick({ detail: 1, currentTarget: {} }));
  expect(sent).toEqual([]);
  submit();
  expect(sent).toEqual([]); // nothing goes without a reason
  type("the footer is missing");
  flushSync(() => press(box, "Close"));
  expect(requestsState("/p").drafts).toEqual({ "T:1": "the footer is missing" });
  flushSync(() => pressOpener(box, "request number 1"));
  await settle();
  submit();
  await settle();
  expect(sent).toEqual([{ act: "reopen", from: "review", why: "the footer is missing" }]);
  expect(requestsState("/p").drafts).toEqual({});
  expect(inWindow()).toContain("Opened again.");
  expect(inWindow()).toContain("Undo");
  expect(inWindow()).toContain("1 of 2"); // no jump to the next one
});

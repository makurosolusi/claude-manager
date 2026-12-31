// The cards' shared reader (T-1774, 2B): what a card read is there on its first draw after a remount and after a reload, a
// changed key shows nothing of another, and a name not allowed is absent from the tab's copy.
import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { hold, LATE_MS, lateSince, resetStore, seed } from "../src/web/lib/api.store.ts";
import { dropTab, readTab, TAB_KEY, writeTab } from "../src/web/lib/view.tab.ts";
import { heldName, useDockRead, type DockRead } from "../src/web/lib/workspace.dock.read.ts";
import { useBrowserList, BROWSERS } from "../src/web/components/workspace.dock.browser.read.ts";
import { RequestsList } from "../src/web/components/workspace.dock.requests.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const me = { viewer: "viewer-a", privacy: false };
const real = (["sessionStorage", "localStorage"] as const).map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const boxes = new Map<string, string>();
let restore = () => {};
let root: Root | null = null;
beforeAll(() => {
  restore = installTinyDom();
  const storage = { getItem: (k: string) => boxes.get(k) ?? null, setItem: (k: string, v: string) => void boxes.set(k, v), removeItem: (k: string) => void boxes.delete(k) };
  for (const [n] of real) Object.defineProperty(globalThis, n, { configurable: true, value: storage });
});
beforeEach(() => { boxes.clear(); readTab(me); });
afterEach(() => { close(); setSystemTime(); resetStore(); dropTab(); });
afterAll(async () => {
  await Bun.sleep(20);
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
  restore();
});

/** Every draw of the card, the first one first. */
let draws: DockRead<string>[] = [];
let answer: () => Promise<string>;
const held = () => new Promise<string>(() => {});
interface Props { name: string; id: string; stamp?: string; on?: boolean }
function Card({ name, id, stamp, on = true }: Props) {
  draws.push(useDockRead(answer, { on, ms: 0, name, key: id, stamp }));
  return null;
}
const draw = (props: Props) => { draws = []; root ??= createRoot(tinyBox()); flushSync(() => root!.render(<Card {...props} />)); };
function close() { flushSync(() => root?.unmount()); root = null; }
const reload = () => { close(); writeTab(); resetStore(); seed(readTab(me)); };

/** Shows the card of `name` for key "a", read once. */
async function filled(name: string) {
  answer = async () => "rows of a";
  draw({ name, id: "a" });
  await Bun.sleep(10);
  expect(draws.at(-1)!.data).toBe("rows of a");
  answer = held;
}

test("a card shown again draws what it read on its first draw", async () => {
  await filled("card:since");
  close();
  await Bun.sleep(5);
  draw({ name: "card:since", id: "a" });
  expect([draws[0]!.data, draws[0]!.restored]).toEqual(["rows of a", false]);
  expect(draws[0]!.okAt).toBeGreaterThan(0);
});

test("after a reload an allowed name is there on the first draw, marked until it is read again", async () => {
  await filled("card:since");
  reload();
  answer = held;
  draw({ name: "card:since", id: "a" });
  expect([draws[0]!.data, draws[0]!.restored]).toEqual(["rows of a", true]);
});

test("a kept card that reads nothing is never late; once it reads, its read gets the full time", async () => {
  const okAt = Date.now() - 11 * 60 * 60_000;
  seed([{ url: "cm:card:rules?k=a", path: "card:rules", data: "old rules", okAt }]);
  answer = held;
  draw({ name: "card:rules", id: "a", on: false });
  await Bun.sleep(10);
  expect([draws.at(-1)!.data, lateSince(Date.now() + LATE_MS + 2_000)]).toEqual(["old rules", null]);
  setSystemTime(new Date(Date.now() + 60_000));
  draw({ name: "card:rules", id: "a", on: true });
  await Bun.sleep(10);
  expect(lateSince(Date.now() + 1_000)).toBeNull();
  expect(lateSince(Date.now() + LATE_MS + 2_000)).toBe(okAt);
  draw({ name: "card:rules", id: "a", on: false });
  await Bun.sleep(10);
  expect([draws.at(-1)!.data, lateSince(Date.now() + LATE_MS + 2_000)]).toEqual(["old rules", null]);
});

test("the kept browser list of a card that is off is never late; switched on, late counts from then", async () => {
  const okAt = Date.now() - 3 * 60 * 60_000;
  seed([{ url: `cm:${BROWSERS}`, path: BROWSERS, data: { sessions: [], seen: [] }, okAt }]);
  const fetched = spyOn(globalThis, "fetch").mockImplementation((() => new Promise<Response>(() => {})) as unknown as typeof fetch);
  function Browsers({ on }: { on: boolean }) { useBrowserList(on); return null; }
  const show = async (on: boolean) => { root ??= createRoot(tinyBox()); flushSync(() => root!.render(<Browsers on={on} />)); await Bun.sleep(10); };
  try {
    await show(false);
    expect(lateSince(Date.now() + LATE_MS + 2_000)).toBeNull();
    setSystemTime(new Date(Date.now() + 60_000));
    await show(true);
    expect(lateSince(Date.now() + 1_000)).toBeNull();
    expect(lateSince(Date.now() + LATE_MS + 2_000)).toBe(okAt);
  } finally {
    close();
    fetched.mockRestore();
  }
});

test("the requests list only looks at its kept page: late is for whoever reads it", async () => {
  const okAt = Date.now() - 3 * 60 * 60_000;
  const name = heldName("card:requests", "/p");
  seed([{ url: `cm:${name}`, path: "card:requests", data: { days: [], open: [], next: null }, okAt }]);
  root = createRoot(tinyBox());
  flushSync(() => root!.render(<RequestsList project="/p" hidePaths={false} readOnly />));
  await Bun.sleep(10);
  expect(lateSince(Date.now() + LATE_MS + 2_000)).toBeNull();
});

test("a changed key never shows another key's answer, and a new stamp keeps what is shown", async () => {
  await filled("card:since");
  draw({ name: "card:since", id: "a", stamp: "2" });
  expect(draws.map((d) => d.data)).toEqual(["rows of a"]);
  draw({ name: "card:since", id: "b" });
  expect(draws.map((d) => d.data)).toEqual([null]);
  draw({ name: "card:since", id: "a" });
  expect(draws[0]!.data).toBe("rows of a");
});

test("a late answer and a late failure of the old key do not reach the new one", async () => {
  let fail!: (e: Error) => void;
  answer = () => new Promise((_ok, no) => { fail = no; });
  draw({ name: "card:since", id: "a" });
  await Bun.sleep(5);
  answer = held;
  draw({ name: "card:since", id: "b" });
  fail(new Error("late"));
  await Bun.sleep(10);
  expect([draws.at(-1)!.data, draws.at(-1)!.fail]).toEqual([null, null]);
});

test.each(["card:people", "card:telegram", "card:messages", "card:managers", "card:now.hints", "card:request.detail", "card:task.messages", "card:not.decided"])(
  "%s stays between pages but is absent from the tab copy",
  async (name) => {
    await filled(name);
    close();
    await Bun.sleep(5);
    draw({ name, id: "a" });
    expect(draws[0]!.data).toBe("rows of a");
    close();
    hold("card:since", "an allowed one");
    writeTab();
    expect(boxes.get(TAB_KEY)).toContain("an allowed one");
    expect(boxes.get(TAB_KEY)).not.toContain("rows of a");
  },
);

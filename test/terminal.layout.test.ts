import { afterEach, beforeEach, expect, test } from "bun:test";
import { goToTerminal, onTerminalShow } from "../src/web/lib/terminal.goto.ts";
import {
  cyclePane, dropSide, emptyLayout, equalize, fits, focusPane, join, move, neighbour, paneOf, panes, readLayout, rects,
  roomFor, select, setRatio, split, sync, writeLayout, type Edge, type Layout, type LayoutShell, type Node, type Side, type Split,
} from "../src/web/lib/terminal.layout.ts";

const store = new Map<string, string>();
const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const useStorage = (value: unknown) => Object.defineProperty(globalThis, "localStorage", { configurable: true, value });
beforeEach(() => {
  store.clear();
  useStorage({ getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
});
afterEach(() => {
  if (realStorage) Object.defineProperty(globalThis, "localStorage", realStorage);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

const shells = (...ids: string[]): LayoutShell[] => ids.map((id) => ({ id }));
const freeze = <T>(value: T): T => {
  if (value && typeof value === "object") Object.values(value).forEach(freeze);
  return Object.freeze(value);
};
const start = (...ids: string[]) => freeze(sync(emptyLayout(), shells(...ids)));
const tabs = (l: Layout) => panes(l).map((p) => p.tabs);
const pane = (l: Layout, shell: string) => paneOf(l, shell)!.id;
/** Five panes side by side, a to e. */
const five = () => [..."bcde"].reduce((l, id, i) => freeze(split(l, pane(l, "abcde"[i]!), "right", id)), start("a"));

test("moving a tab to the right splits the pane and focuses the moved shell", () => {
  const one = start("a", "b");
  const two = move(one, "b", pane(one, "a"), "right");
  expect(two.root).toMatchObject({ kind: "split", dir: "row", ratio: 0.5, a: { tabs: ["a"] }, b: { tabs: ["b"], active: "b" } });
  expect(two.focus).toBe(pane(two, "b"));
});

test("moving it back to the center leaves one pane and no split", () => {
  const two = freeze(move(start("a", "b"), "b", "p1", "right"));
  const back = move(two, "b", pane(two, "a"), "center");
  expect(back.root).toEqual({ kind: "pane", id: "p1", tabs: ["a", "b"], active: "b" });
  expect(back.focus).toBe("p1");
});

test("move places up and left before the old pane, and reorders with an index", () => {
  const one = start("a", "b", "c");
  expect(move(one, "c", "p1", "up").root).toMatchObject({ dir: "column", a: { tabs: ["c"] }, b: { tabs: ["a", "b"] } });
  expect(move(one, "c", "p1", "left").root).toMatchObject({ dir: "row", a: { tabs: ["c"] } });
  expect(tabs(move(one, "c", "p1", "center", 0))).toEqual([["c", "a", "b"]]);
  expect(tabs(move(one, "a", "p1", "center", 99))).toEqual([["b", "c", "a"]]);
});

test("moves that change nothing return the same object", () => {
  const one = start("a");
  const two = start("a", "b");
  expect(move(two, "b", "p1", "center")).toBe(two);
  expect(move(two, "a", "p1", "center", 0)).toBe(two);
  expect(move(one, "a", "p1", "right")).toBe(one);
  expect(move(two, "zz", "p1", "right")).toBe(two);
  expect(move(two, "a", "nowhere", "right")).toBe(two);
});

test("when the active tab leaves, its right neighbour takes over, else the left one", () => {
  const l = freeze(select(start("a", "b", "c"), "b"));
  expect(paneOf(move(l, "b", "p1", "right"), "a")!.active).toBe("c");
  expect(paneOf(sync(l, shells("a")), "a")!.active).toBe("a");
});

test("split: new shell, shell already synced in, and an empty pane", () => {
  const one = start("a");
  const two = split(one, "p1", "down", "n");
  expect(two.root).toMatchObject({ dir: "column", a: { tabs: ["a"] }, b: { tabs: ["n"], active: "n" } });
  expect(two.focus).toBe(pane(two, "n"));
  expect(tabs(split(sync(one, shells("a", "n")), "p1", "right", "n"))).toEqual([["a"], ["n"]]);
  expect(split(emptyLayout(), "p1", "right", "n").root).toEqual({ kind: "pane", id: "p1", tabs: ["n"], active: "n" });
  expect(split(one, "nowhere", "right", "n")).toBe(one);
});

test("a gone shell in a middle pane collapses it and the others keep their order", () => {
  const l = five();
  expect(tabs(l)).toEqual([["a"], ["b"], ["c"], ["d"], ["e"]]);
  expect(tabs(sync(l, shells("a", "b", "d", "e")))).toEqual([["a"], ["b"], ["d"], ["e"]]);
});

test("losing the focused pane focuses its neighbour; the last pane stays when empty", () => {
  const l = freeze(focusPane(five(), pane(five(), "c")));
  const next = sync(l, shells("a", "b", "d", "e"));
  expect(next.focus).toBe(pane(next, "d"));
  const none = sync(l, []);
  expect(none.root).toMatchObject({ kind: "pane", tabs: [], active: null });
  expect(none.focus).toBe(none.root.id);
});

test("sync with the same shells twice gives the same object", () => {
  const once = sync(five(), shells(..."abcde"));
  expect(sync(once, shells(..."abcde"))).toBe(once);
  const empty = emptyLayout();
  expect(sync(empty, [])).toBe(empty);
});

test("an agent's log appearing changes neither focus nor active tabs", () => {
  const before = freeze(focusPane(split(start("a"), "p1", "right", "b"), "p1"));
  const l = freeze(focusPane(before, pane(before, "b")));
  const after = sync(l, [...shells("a", "b"), { id: "log", kind: "log" }]);
  expect(after.focus).toBe(l.focus);
  expect(panes(after).map((p) => p.active)).toEqual(["a", "b"]);
  expect(tabs(after)).toEqual([["a"], ["b", "log"]]);
  // The next agent shell joins the pane that holds one, wherever the owner is.
  const more = sync(focusPane(after, "p1"), [...shells("a", "b"), { id: "log", kind: "log" }, { id: "ag", owner: {} }]);
  expect(tabs(more)).toEqual([["a"], ["b", "log", "ag"]]);
});

test("a first load shows the owner's shell, not an agent's", () => {
  expect(sync(emptyLayout(), [{ id: "log", kind: "log" }, { id: "a" }]).root).toMatchObject({ tabs: ["log", "a"], active: "a" });
  expect(sync(emptyLayout(), [{ id: "log", kind: "log" }]).root).toMatchObject({ active: "log" });
});

test("select, focus, cycle, ratio and equalize", () => {
  const l = freeze(split(start("a", "c"), "p1", "right", "b"));
  const id = l.root.id;
  expect(select(l, "c")).toMatchObject({ focus: "p1" });
  expect(select(l, "b")).toBe(l);
  expect(select(l, "zz")).toBe(l);
  expect(focusPane(l, "nowhere")).toBe(l);
  expect(cyclePane(l, 1).focus).toBe("p1");
  expect(cyclePane(l, -1).focus).toBe("p1");
  const single = start("a");
  expect(cyclePane(single, 1)).toBe(single);
  expect((setRatio(l, id, 2).root as Split).ratio).toBe(0.9);
  expect((setRatio(l, id, -1).root as Split).ratio).toBe(0.1);
  expect(setRatio(l, id, NaN)).toBe(l);
  expect(equalize(l, id)).toBe(l);
  expect((equalize(setRatio(l, id, 0.3), id).root as Split).ratio).toBe(0.5);
});

test("join gives the tabs to the first pane of the sibling, which keeps its active tab", () => {
  const l = freeze(split(split(start("a", "x"), "p1", "right", "b"), "p1", "down", "c"));
  const joined = join(l, pane(l, "b"));
  expect(tabs(joined)).toEqual([["a", "x", "b"], ["c"]]);
  expect(joined.focus).toBe("p1");
  expect(paneOf(joined, "b")!.active).toBe("a");
  const single = start("a");
  expect(join(single, "p1")).toBe(single);
});

test("neighbour finds the pane on that side", () => {
  const l = freeze(split(split(start("a"), "p1", "right", "b"), "p1", "down", "c"));
  expect(neighbour(l, pane(l, "b"), "left")!.tabs).toEqual(["a"]);
  expect(neighbour(l, pane(l, "c"), "up")!.tabs).toEqual(["a"]);
  expect(neighbour(l, pane(l, "c"), "right")!.tabs).toEqual(["b"]);
  expect(neighbour(l, pane(l, "a"), "left")).toBeNull();
});

test("areas and dividers of a nested layout fill 401 x 299 exactly", () => {
  const l = setRatio(split(split(start("a"), "p1", "right", "b"), "p1", "down", "c"), "s3", 0.37);
  const out = rects(l, 401, 299, 5);
  expect(out.panes).toHaveLength(3);
  expect(out.dividers.map((d) => d.dir)).toEqual(["column", "row"]);
  const covered = new Uint8Array(401 * 299);
  for (const r of [...out.panes, ...out.dividers]) {
    expect([r.x, r.y, r.w, r.h].every(Number.isInteger)).toBe(true);
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) covered[y * 401 + x]!++;
  }
  expect(covered.every((n) => n === 1)).toBe(true);
});

test("a 320 px panel offers only up and down splits", () => {
  const l = start("a");
  const offered = (height: number) => (["left", "right", "up", "down"] as Edge[]).map((side) => roomFor(l, "p1", side, 320, height, 5));
  expect(offered(300)).toEqual([false, false, true, true]);
  expect(offered(244)).toEqual([false, false, false, false]);
  expect(roomFor(l, "p1", "right", 485, 120, 5)).toBe(true);
  expect(roomFor(l, "nowhere", "down", 900, 900, 5)).toBe(false);
  const two = split(l, "p1", "right", "b");
  expect(fits(two, 485, 300, 5)).toBe(true);
  expect(fits(two, 320, 300, 5)).toBe(false);
});

test("dropSide: outer quarters give a side, the nearest edge wins in a corner", () => {
  const r = { x: 100, y: 50, w: 400, h: 200 };
  expect(dropSide(r, 300, 150)).toBe("center");
  expect(dropSide(r, 110, 150)).toBe("left");
  expect(dropSide(r, 490, 150)).toBe("right");
  expect(dropSide(r, 300, 60)).toBe("up");
  expect(dropSide(r, 300, 240)).toBe("down");
  expect(dropSide(r, 120, 55)).toBe("up");
  expect(dropSide({ ...r, w: 0 }, 100, 60)).toBe("center");
});

test("a written layout is read back; bad or blocked storage gives an empty one", () => {
  const l = five();
  writeLayout("proj", l);
  expect(store.has("cm-terminal-layout:proj")).toBe(true);
  expect(readLayout("proj")).toEqual(l);
  expect(readLayout("other")).toEqual(emptyLayout());

  const leaf = (id: string, shell: string) => ({ kind: "pane", id, tabs: [shell], active: shell });
  let deep: unknown = leaf("p0", "s0");
  for (let i = 1; i < 200; i++) deep = { kind: "split", id: `s${i}`, dir: "row", ratio: 0.5, a: deep, b: leaf(`p${i}`, `sh${i}`) };
  const two = (b: unknown) => JSON.stringify({ v: 1, focus: "p1", root: { kind: "split", id: "s", dir: "row", ratio: 0.5, a: leaf("p1", "a"), b } });
  const bad = [
    '{"v":1,"root":null}', "{nonsense", "null", JSON.stringify({ v: 2, root: leaf("p1", "a"), focus: "p1" }),
    JSON.stringify({ v: 1, root: deep, focus: "p0" }), two(leaf("p2", "a")), two(leaf("p1", "b")),
    two({ kind: "pane", id: "p2", tabs: [], active: null }), two({ kind: "pane", id: "p2", tabs: [7], active: null }),
    two({ ...leaf("p2", "b"), active: "zz" }),
  ];
  for (const text of bad) {
    store.set("cm-terminal-layout:proj", text);
    expect(readLayout("proj")).toEqual(emptyLayout());
  }

  const blocked = () => { throw new Error("blocked"); };
  useStorage({ getItem: blocked, setItem: blocked });
  expect(readLayout("proj")).toEqual(emptyLayout());
  expect(() => writeLayout("proj", l)).not.toThrow();
});

test("500 random moves, splits, joins and syncs keep every living shell exactly once and no empty half", () => {
  let seed = 2598;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = <T>(list: T[]) => list[random(list.length)]!;
  let alive: LayoutShell[] = [];
  let layout = emptyLayout();
  let made = 0;
  const born = (): LayoutShell => ({ id: `sh${++made}`, ...(random(4) ? {} : { kind: "log" as const }) });
  const check = (n: Node, lone: boolean, ids: string[]) => {
    ids.push(n.id);
    if (n.kind === "split") return void [n.a, n.b].forEach((half) => check(half, false, ids));
    if (!lone) expect(n.tabs.length).toBeGreaterThan(0);
    expect(n.tabs.length ? n.tabs.includes(n.active!) : n.active === null).toBe(true);
  };
  for (let step = 0; step < 500; step++) {
    const before = freeze(layout);
    const target = pick(panes(before)).id;
    const side = pick<Side>(["center", "left", "right", "up", "down"]);
    const kind = random(5);
    if (kind === 0 && alive.length) layout = move(before, pick(alive).id, target, side, random(2) ? random(4) : undefined);
    else if (kind === 1) {
      const shell = born();
      alive.push(shell);
      layout = split(before, target, side === "center" ? "right" : side, shell.id);
    } else if (kind === 2) layout = join(before, target);
    else {
      if (kind === 3) alive.push(born());
      else alive = alive.filter(() => random(5) > 0);
      layout = sync(before, alive);
    }
    const ids: string[] = [];
    check(layout.root, true, ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect(panes(layout).some((p) => p.id === layout.focus)).toBe(true);
    expect(panes(layout).flatMap((p) => p.tabs).sort()).toEqual(alive.map((s) => s.id).sort());
  }
});

test("goToTerminal reaches every listener until it unsubscribes", () => {
  const seen: (string | null)[] = [];
  expect(goToTerminal("a")).toBe(false);
  const off = onTerminalShow((shell) => void seen.push(shell));
  expect(goToTerminal("b")).toBe(true);
  off();
  expect(goToTerminal(null)).toBe(false);
  expect(seen).toEqual(["b"]);
});

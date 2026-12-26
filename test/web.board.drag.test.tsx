import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { WorkspaceBoard } from "../src/web/components/workspace.board.tsx";
import { CARD_GAP, dropIndex, slideOffset } from "../src/web/lib/board.drag.ts";
import { buildBoard, landingIndex, planMove, type BoardMove } from "../src/web/lib/workspace.board.ts";
import { emptySidebar, type SidebarDoc, type SidebarGroup } from "../src/web/lib/workspace.sidebar.ops.ts";
import type { ProjectNode } from "../src/web/lib/workspace.sidebar.model.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const node = (name: string, group: string | null = "a", pinned = false): ProjectNode =>
  ({ root: { id: `/p/${name}`, name, path_display: `~/p/${name}` }, group, pinned, chats: [], worktrees: [], hiddenNodes: [], at: null }) as unknown as ProjectNode;
const tags: SidebarGroup[] = [{ id: "a", name: "Alpha", color: "blue" }, { id: "b", name: "Beta", color: "red" }];
const three = () => [node("x"), node("y"), node("z")];
const docOf = (projects: readonly ProjectNode[]): SidebarDoc => ({
  ...emptySidebar(), groups: tags, order: projects.map((p) => p.root.id),
  member: Object.fromEntries(projects.flatMap((p) => (p.group ? [[p.root.id, p.group]] : []))), pins: projects.filter((p) => p.pinned).map((p) => p.root.id),
});
const names = (doc: SidebarDoc) => doc.order.map((p) => p.slice(3));

describe("where a card lands", () => {
  const boxes = [0, 1, 2].map((i) => ({ start: i * 60, size: 52 }));
  const span = 52 + CARD_GAP;
  test("above, between, below, and an empty column", () => {
    expect(dropIndex(5, boxes, span)).toBe(0);
    expect(dropIndex(90, boxes, span)).toBe(1);
    expect(dropIndex(500, boxes, span)).toBe(3);
    expect(dropIndex(300, [], span)).toBe(0);
  });
  test("a card picked up stays in its own slot wherever in it the pointer is", () => {
    for (const y of [61, 86, 111]) expect(dropIndex(y, boxes, span)).toBe(1);
  });
  test("only the cards from the slot on slide", () => {
    expect([0, 1, 2].map((i) => slideOffset(i, 1, span))).toEqual([0, span, span]);
    expect(slideOffset(2, null, span)).toBe(0);
  });
  test("pinned cards stay first", () => {
    const others = [node("p", "a", true), node("q"), node("r")];
    expect(landingIndex(others, false, 0)).toBe(1);
    expect(landingIndex(others, true, 3)).toBe(1);
    expect(landingIndex(others, false, 9)).toBe(3);
  });
});

describe("planMove", () => {
  test("same column stores the order; undo restores it", () => {
    const projects = three();
    const move = planMove(tags, projects, "", "/p/z", { group: "a", index: 0 })!;
    const after = move.edit(docOf(projects));
    expect(names(after)).toEqual(["z", "x", "y"]);
    expect(move.text).toBe("z moved to Alpha, position 1 of 3");
    expect(names(move.undo(after))).toEqual(["x", "y", "z"]);
  });
  test("another tag changes tag and place together, undo takes both back", () => {
    const projects = [...three(), node("m", "b"), node("n", "b")];
    const move = planMove(tags, projects, "", "/p/x", { group: "b", index: 1 })!;
    const after = move.edit(docOf(projects));
    expect(after.member["/p/x"]).toBe("b");
    expect(names(after)).toEqual(["y", "z", "m", "x", "n"]);
    const back = move.undo(after);
    expect(back.member["/p/x"]).toBe("a");
    expect(names(back)).toEqual(["x", "y", "z", "m", "n"]);
  });
  test("the same place saves nothing", () => {
    expect(planMove(tags, three(), "", "/p/y", { group: "a", index: 1 })).toBeNull();
    expect(planMove(tags, [node("p", "a", true), node("x")], "", "/p/x", { group: "a", index: 0 })).toBeNull();
  });
  test("with a search, hidden cards keep their places", () => {
    const projects = [node("car"), node("dog"), node("cat"), node("owl"), node("cow")];
    expect(buildBoard(tags, projects, "ca").columns[0]!.projects).toHaveLength(2);
    const top = planMove(tags, projects, "ca", "/p/cat", { group: "a", index: 0 })!;
    expect(names(top.edit(docOf(projects)))).toEqual(["cat", "car", "dog", "owl", "cow"]);
    const end = planMove(tags, projects, "ca", "/p/car", { group: "a", index: 1 })!;
    expect(names(end.edit(docOf(projects)))).toEqual(["dog", "cat", "car", "owl", "cow"]);
  });
  test("a drop on the strip pins; undo unpins", () => {
    const projects = three();
    const move = planMove(tags, projects, "", "/p/y", { group: "a", index: 0, pin: true })!;
    const after = move.edit(docOf(projects));
    expect(after.pins).toEqual(["/p/y"]);
    expect(move.text).toBe("y pinned in Alpha");
    expect(move.undo(after).pins).toEqual([]);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
describe("the board while a card is held", () => {
  let restore = (): void => undefined;
  const listeners: ((e: any) => void)[] = [];
  const g = globalThis as any;
  const hadCss = "CSS" in g;
  beforeAll(() => {
    restore = installTinyDom();
    if (!hadCss) g.CSS = { escape: (s: string) => s };
    Object.getPrototypeOf(tinyBox()).focus = () => {}; // the board's search box takes the focus when it opens
    const add = g.document.addEventListener;
    g.document.addEventListener = (type: string, fn: (e: any) => void) => { if (type === "keydown") listeners.push(fn); add(type, fn); };
  });
  afterAll(async () => { await Bun.sleep(20); if (!hadCss) delete g.CSS; restore(); });

  let root: Root;
  let moves: BoardMove[];
  let closed: number;
  const draw = (projects: ProjectNode[]) => {
    flushSync(() => root.render(
      <WorkspaceBoard tags={tags} projects={projects} now={0} editable dragId={null} onTag={() => {}} onMove={(m) => moves.push(m)} onClose={() => { closed++; }} />,
    ));
  };
  beforeEach(() => { moves = []; closed = 0; listeners.length = 0; root = createRoot(tinyBox()); });
  afterEach(() => flushSync(() => root.unmount()));

  const all = (from: any = g.document.body): any[] => [from, ...(from.childNodes ?? []).flatMap((c: any) => all(c))];
  const propsOf = (el: any): any => Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))?.[1];
  const find = (attr: string, value?: string) => all().filter((n) => n.attributes?.has(attr) && (value === undefined || n.getAttribute(attr) === value));
  const slots = () => find("data-board-slot").length;
  /** The column's items in order, "_" where the slot is. */
  const layoutOf = (column: string) => {
    const nodes = all(find("data-tag-drop", column)[0]);
    const inItems = new Set(nodes.filter((n) => n.attributes?.has("data-board-item")).flatMap((n) => all(n)));
    return nodes.flatMap((n) => {
      // A slot inside a card's wrapper stands before that card.
      if (n.attributes?.has("data-board-item")) return [...(all(n).some((c) => c.attributes?.has("data-board-slot")) ? ["_"] : []), n.getAttribute("data-board-item").slice(3)];
      return n.attributes?.has("data-board-slot") && !inItems.has(n) ? ["_"] : [];
    });
  };
  /** An event over a column whose other cards are 52 px tall, one under another. */
  const over = (ids: string[], y: number) => {
    const items = ids.map((id, i) => ({ offsetTop: i * 60, offsetHeight: 52, getAttribute: () => `/p/${id}` }));
    const list = { getBoundingClientRect: () => ({ top: 0, left: 0 }), scrollTop: 0, scrollLeft: 0, querySelectorAll: () => items };
    return { clientX: 0, clientY: y, currentTarget: { querySelector: () => list }, dataTransfer: {}, preventDefault() {}, stopPropagation() {} };
  };
  const pickUp = async (name: string) => {
    flushSync(() => propsOf(find("data-board-card", `/p/${name}`)[0]).onDragStart({ currentTarget: {}, dataTransfer: { setData() {} } }));
    await Bun.sleep(60);
    flushSync(() => {});
  };
  const column = (id: string) => propsOf(find("data-tag-drop", id)[0]);

  const strip = () => find("data-board-pinned")[0];
  const stripRow = () => all(strip()).find((n) => n.attributes?.has("data-board-list"));
  test("the empty Pinned strip is there before, during and after a hover, with its hint and no slot", async () => {
    draw(three());
    expect(strip()).toBeDefined();
    expect(strip().textContent).toContain("Drop here to pin");
    await pickUp("x");
    flushSync(() => propsOf(strip()).onDragOver(over([], 0)));
    expect(all(strip()).filter((n) => n.attributes?.has("data-board-slot"))).toHaveLength(0);
    expect(propsOf(stripRow()).className).toContain("hidden");
    flushSync(() => propsOf(strip()).onDrop(over([], 0)));
    expect(moves[0]!.text).toBe("x pinned in Alpha");
  });
  test("lifting the only pinned card leaves it in the strip's row at no width, so the strip keeps its height", async () => {
    draw([node("p", "a", true), node("x")]);
    await pickUp("p");
    expect(propsOf(stripRow()).className).not.toContain("hidden");
    const held = all(stripRow()).find((n) => n.getAttribute?.("data-board-card") === "/p/p");
    expect(propsOf(held.parentNode).className).toContain("w-0");
    expect(propsOf(held.parentNode).className).not.toContain("absolute");
  });
  test("the slot starts where the card was, follows the pointer, and the drop stores that place", async () => {
    const projects = three();
    draw(projects);
    await pickUp("z");
    expect(layoutOf("a")).toEqual(["x", "y", "_"]);
    flushSync(() => column("a").onDragOver(over(["x", "y"], 5)));
    expect(layoutOf("a")).toEqual(["_", "x", "y"]);
    flushSync(() => column("a").onDrop(over(["x", "y"], 5)));
    expect(slots()).toBe(0);
    expect(names(moves[0]!.edit(docOf(projects)))).toEqual(["z", "x", "y"]);
  });
  test("over an empty column the slot opens there and closes at home", async () => {
    draw(three());
    await pickUp("x");
    flushSync(() => column("b").onDragOver(over([], 20)));
    expect(slots()).toBe(1);
    expect(layoutOf("b")).toEqual(["_"]);
    expect(layoutOf("a")).toEqual(["y", "z"]);
  });
  test("dropping in the same place saves nothing", async () => {
    draw(three());
    await pickUp("y");
    flushSync(() => column("a").onDrop(over(["x", "z"], 70)));
    expect(moves).toHaveLength(0);
    expect(slots()).toBe(0);
  });
  test("live updates wait while a card is held", async () => {
    draw(three());
    await pickUp("x");
    draw([node("z"), node("y"), node("x")]);
    expect(layoutOf("a")).toEqual(["_", "y", "z"]);
  });
  test("Escape clears the drag and leaves the board open; the next Escape closes it", async () => {
    draw(three());
    await pickUp("x");
    const escape = () => flushSync(() => listeners.forEach((fn) => fn({ key: "Escape", defaultPrevented: false, preventDefault() {} })));
    escape();
    expect([slots(), closed, moves.length]).toEqual([0, 0, 0]);
    escape();
    expect(closed).toBe(1);
  });
  test("Alt+arrows move the focused card within and across columns", () => {
    const projects = three();
    draw(projects);
    const press = (key: string) => flushSync(() => propsOf(find("data-board-card", "/p/y")[0]).onKeyDown({ key, altKey: true, preventDefault() {}, currentTarget: {} }));
    press("ArrowUp");
    expect(names(moves[0]!.edit(docOf(projects)))).toEqual(["y", "x", "z"]);
    press("ArrowRight");
    expect(moves[1]!.text).toBe("y moved to Beta, position 1 of 1");
    press("ArrowLeft");
    expect(moves).toHaveLength(2);
  });
});

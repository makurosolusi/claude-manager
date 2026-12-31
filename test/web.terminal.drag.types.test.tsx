// A browser empties a drag's DataTransfer once the event is over; React may run a state updater only later.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useTabDrag, type TabDrag } from "../src/web/components/workspace.shell.panes.tsx";
import { TERMINAL_DRAG_TYPE } from "../src/web/lib/terminal.drag.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const heard = new Map<string, Set<(e: unknown) => void>>();
const undo: (() => void)[] = [];
let drag: TabDrag;

function Page() {
  drag = useTabDrag({ area: { current: null }, ids: ["a"], landing: () => null, onDrop: () => {}, onEnd: () => {} });
  return null;
}

beforeAll(() => {
  undo.push(installTinyDom());
  const g = globalThis as Record<string, unknown>;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const { addEventListener, removeEventListener } = window;
  Object.assign(window, {
    addEventListener: (type: string, f: (e: unknown) => void) => heard.set(type, (heard.get(type) ?? new Set()).add(f)),
    removeEventListener: (type: string, f: (e: unknown) => void) => heard.get(type)?.delete(f),
  });
  undo.push(() => { Object.assign(window, { addEventListener, removeEventListener }); delete g.IS_REACT_ACT_ENVIRONMENT; });
});
afterAll(() => undo.reverse().forEach((f) => f()));

test("the dragged tab stays the dragged one when its own drag enters an element", async () => {
  const root = createRoot(tinyBox());
  await act(async () => root.render(<Page />));
  const start = () => drag.tab("a").onDragStart({ dataTransfer: { setData: () => {}, effectAllowed: "" } } as never);
  await act(async () => start());
  let over = false;
  await act(async () => {
    start(); // an update already waits, so React runs the next updater only when it draws
    const dataTransfer = { get types() { return over ? [] : [TERMINAL_DRAG_TYPE, `${TERMINAL_DRAG_TYPE}.a`]; } };
    heard.get("dragenter")!.forEach((f) => f({ dataTransfer }));
    over = true;
  });
  expect(drag.shell).toBe("a");
  await act(async () => root.unmount());
});

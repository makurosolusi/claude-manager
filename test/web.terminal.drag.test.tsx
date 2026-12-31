// The chat as the place where a dragged terminal gets its own window: which events light it, and what a drop there does.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChatDropZone, useChatDrop } from "../src/web/components/terminal.drag.chat.tsx";
import { TERMINAL_DRAG_TYPE, type Point } from "../src/web/lib/terminal.drag.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const heard = new Map<string, Set<(e: unknown) => void>>();
const chat = { getBoundingClientRect: () => ({ top: 0, left: 0, width: 400, height: 600 }) };
/** Two elements of the chat, and one of the panel. */
const message = { closest: () => chat };
const composer = { closest: () => chat };
const panel = { closest: () => null };
const drops: Point[] = [];
const undo: (() => void)[] = [];
let root: Root;

function Page({ on }: { on: boolean }) { return <ChatDropZone zone={useChatDrop(on, (at) => drops.push(at))} />; }
const draw = (on: boolean) => act(async () => root.render(<Page on={on} />));
const lit = () => document.body.textContent!.includes("Drop to open in its own window");
const fire = async (type: string, target: object = message, types: string[] = [TERMINAL_DRAG_TYPE]) => {
  const e = { target, taken: false, screenX: 70, screenY: 90, dataTransfer: { types, dropEffect: "none" },preventDefault() { e.taken = true; } };
  await act(async () => heard.get(type)?.forEach((f) => f(e)));
  return e;
};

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
beforeEach(async () => { drops.length = 0; root = createRoot(tinyBox()); await draw(true); });
afterEach(async () => { await act(async () => root.unmount()); });
afterAll(() => undo.reverse().forEach((f) => f()));

test("lit over the chat only, without a flicker between its children, and dark once the pointer left the page", async () => {
  expect(lit()).toBe(false);
  expect([(await fire("dragenter")).taken, lit()]).toEqual([true, true]); // a quick hand lets go before the first dragover
  const over = await fire("dragover");
  expect([lit(), over.taken, over.dataTransfer.dropEffect]).toEqual([true, true, "move"]);
  await fire("dragenter", composer);
  await fire("dragleave", message); // the browser enters the next one first
  expect(lit()).toBe(true);
  await fire("dragleave", composer);
  expect(lit()).toBe(false);
  await fire("dragover");
  expect([(await fire("dragover", panel)).taken, lit()]).toEqual([false, false]);
});

test("a drop on the chat tells the point on the screen; one elsewhere nothing", async () => {
  expect((await fire("drop", panel)).taken).toBe(false);
  await fire("dragover");
  expect([(await fire("drop")).taken, drops, lit()]).toEqual([true, [{ x: 70, y: 90 }], false]);
});

test("a file or selected text after a drag whose end was lost: not lit, not taken, so the chat's own drop gets it", async () => {
  await fire("dragover");
  for (const types of [["Files"], ["text/plain", "text/html"], []]) {
    for (const type of ["dragenter", "dragover", "drop"]) expect([type, (await fire(type, message, types)).taken, lit()]).toEqual([type, false, false]);
  }
  expect(drops).toEqual([]);
});

test("no terminal of this page is dragged: nothing is heard; a drag that ended unheard leaves no zone", async () => {
  await fire("dragover");
  await fire("pointermove");
  expect(lit()).toBe(false);
  await fire("dragover");
  await draw(false);
  expect([lit(), [...heard.values()].every((s) => s.size === 0), (await fire("dragover")).taken]).toEqual([false, true, false]);
});

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { DetailWindow, type DetailWindowProps } from "../src/web/components/detail.window.tsx";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1770: the window details open in.

type Proto = { showModal?: () => void; close?: () => void; open?: boolean };
type DialogProps = Record<"onKeyDown" | "onClick" | "onMouseDown" | "onCancel", (e: object) => void>;

let restore = () => {};
let root: Root | null = null;
beforeAll(() => {
  restore = installTinyDom();
  const proto = Object.getPrototypeOf(tinyBox()) as Proto;
  proto.showModal = function (this: Proto) { this.open = true; };
  proto.close = function (this: Proto) { this.open = false; };
});
afterAll(async () => {
  await Bun.sleep(20); // React's last effects run before the page goes
  const proto = Object.getPrototypeOf(tinyBox()) as Proto;
  delete proto.showModal;
  delete proto.close;
  restore();
});
afterEach(() => { flushSync(() => root?.unmount()); root = null; });

function mount(over: Partial<DetailWindowProps> = {}) {
  const box = tinyBox();
  const log: (string | number)[] = [];
  const all: DetailWindowProps = {
    open: true, onClose: () => log.push("close"), title: "Judul", state: "Selesai", children: "isi", footer: "tombol",
    walk: { at: 0, of: 3, onStep: (by) => log.push(by) }, ...over,
  };
  root = createRoot(box);
  const draw = (next: Partial<DetailWindowProps> = {}) => flushSync(() => root!.render(createElement(DetailWindow, { ...all, ...next })));
  draw();
  const dialog = box.firstChild as unknown as Proto & Record<string, unknown>;
  const props = () => Object.entries(dialog).find(([k]) => k.startsWith("__reactProps$"))![1] as DialogProps;
  return { box, dialog, log, draw, props };
}
const key = (k: string, inField = false, extra: object = {}) => ({ key: k, defaultPrevented: false, preventDefault() {}, target: { closest: () => (inField ? {} : null) }, ...extra });

test("shows the title, state, body, footer and where it stands", async () => {
  const w = mount();
  await Bun.sleep(10);
  expect(w.dialog.open).toBe(true);
  for (const part of ["Judul", "Selesai", "isi", "tombol", "1 of 3"]) expect(w.box.textContent).toContain(part);
});

test("the arrow keys walk, within the ends, and never from a text box", async () => {
  const w = mount({ walk: undefined });
  const steps: number[] = [];
  w.draw({ walk: { at: 1, of: 3, onStep: (by) => steps.push(by) } });
  await Bun.sleep(10);
  w.props().onKeyDown(key("ArrowLeft"));
  w.props().onKeyDown(key("ArrowRight"));
  w.props().onKeyDown(key("ArrowRight", true));
  w.props().onKeyDown(key("ArrowRight", false, { metaKey: true }));
  expect(steps).toEqual([-1, 1]);
  w.draw({ walk: { at: 2, of: 3, onStep: (by) => steps.push(by) } });
  w.props().onKeyDown(key("ArrowRight"));
  expect(steps).toEqual([-1, 1]);
});

test("Previous and Next are buttons too", () => {
  const w = mount({ walk: undefined });
  const steps: number[] = [];
  w.draw({ walk: { at: 1, of: 3, onStep: (by) => steps.push(by) } });
  press(w.box, "Next");
  press(w.box, "Previous");
  expect(steps).toEqual([1, -1]);
});

test("Esc, Close and a click outside close it; typed text stops the click outside only", () => {
  const w = mount();
  const outside = () => { w.props().onMouseDown({ target: w.dialog }); w.props().onClick({ target: w.dialog }); };
  w.props().onCancel({ preventDefault() {} });
  press(w.box, "Close");
  outside();
  expect(w.log).toEqual(["close", "close", "close"]);
  // A press inside that is let go outside is not a click outside.
  w.props().onMouseDown({ target: {} });
  w.props().onClick({ target: w.dialog });
  w.draw({ guard: true });
  outside();
  expect(w.log).toHaveLength(3);
});

test("opening focuses the window itself, and Next reaching the end keeps the focus inside", async () => {
  const proto = Object.getPrototypeOf(tinyBox()) as Proto & { focus?: (this: { nodeName: string }) => void };
  const focused: string[] = [];
  proto.focus = function () { focused.push(this.nodeName); };
  const w = mount({ walk: { at: 1, of: 3, onStep: () => {} } });
  await Bun.sleep(10);
  expect(focused[0]).toBe("DIALOG");
  focused.length = 0;
  // The tiny page has no active element, as after a focused button went away.
  w.draw({ walk: { at: 2, of: 3, onStep: () => {} } });
  await Bun.sleep(10);
  delete proto.focus;
  expect(focused).toEqual(["DIALOG"]);
});

test("closing gives the focus back to the opener", async () => {
  let focused = 0;
  const opener = () => ({ focus: () => { focused++; } }) as unknown as HTMLElement;
  const w = mount({ opener });
  await Bun.sleep(10);
  w.draw({ open: false, opener });
  await Bun.sleep(10);
  expect([w.dialog.open, focused]).toEqual([false, 1]);
});

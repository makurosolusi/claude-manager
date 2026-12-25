import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";
import { SessionMenu } from "../src/web/components/manager.session.menu.tsx";
import { RowMenu } from "../src/web/components/managers.row.menu.tsx";
import { cancelSwitch, useHeldSwitch } from "../src/web/lib/handoff.use.ts";
import { handoffWords } from "../src/web/lib/handoff.ts";
import { managerStatus } from "../src/web/lib/managers.status.ts";

const realFetch = globalThis.fetch;
let restore = () => {};
// The tiny page has no dialogs of its own.
type Dialog = { showModal?: () => void; close?: () => void; focus?: () => void };
beforeAll(() => {
  restore = installTinyDom();
  Object.assign(Object.getPrototypeOf(tinyBox()) as Dialog, { showModal() {}, close() {}, focus() {} });
  globalThis.fetch = (async () => Response.json({ error: "not in this test" }, { status: 500 })) as unknown as typeof fetch;
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  globalThis.fetch = realFetch;
  const proto = Object.getPrototypeOf(tinyBox()) as Dialog;
  delete proto.showModal;
  delete proto.close;
  delete proto.focus;
  restore();
});

const manager = (id: string) => ({ id, name: "Ada", cwd: "/p", mode: "terminal", status: "working", waitingOn: null, sessionId: id, pinned: true, pid: 1 });

function Probe({ id }: { id: string }) {
  return createElement("p", null, useHeldSwitch(id)?.name ?? "none");
}

/** Asks for the switch in a menu, closes the menu's view, and says what became of the switch. */
function afterClosing(id: string, menu: ReactElement): string {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(menu));
  flushSync(() => press(box, "Continue in web"));
  flushSync(() => press(box, handoffWords().waitConfirm));
  flushSync(() => root.unmount());
  const html = renderToStaticMarkup(createElement(Probe, { id }));
  cancelSwitch(id);
  return html;
}

const noop = () => {};

describe("Wait, then continue outlives the menu", () => {
  test("the chat's own menu", () => {
    const m = manager("session-menu");
    expect(afterClosing(m.id, createElement(SessionMenu, { manager: m as never, busy: null, onRename: noop, onDefault: noop, onForget: noop, onMode: noop }))).toBe("<p>waiting</p>");
  });
  test("a row of the managers list", () => {
    // A row offers the switch while its manager is idle; running helpers are what it then waits for.
    const m = { ...manager("row-menu"), status: "waiting", waitingOn: { kind: "workers", workers: ["helper"] } };
    const ctl = { busyId: null, mode: noop } as never;
    expect(afterClosing(m.id, createElement(RowMenu, { m: m as never, status: managerStatus(m as never, 0, 1), workers: 1, ctl, ask: noop }))).toBe("<p>waiting</p>");
  });
});

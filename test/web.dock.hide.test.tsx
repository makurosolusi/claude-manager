import { afterAll, beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { TOASTER_ID } from "../src/web/components/toaster.tsx";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import { forgetReads } from "../src/web/lib/api.client.ts";
import { DOCK_HIDDEN_KEY, DOCK_KEPT_KEY } from "../src/web/lib/workspace.dock.order.ts";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// Phone order and Hide with Undo in the Overview (T-1662). test-only fixtures
const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true };
const data: DockData = {
  run: { speaker, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] },
  session: { model: "claude-opus-4-7", usedPct: 38, costUsd: 0.42 },
  board: null, onOpenBoard: () => {},
};

const store = new Map<string, string>();
const g = globalThis as unknown as { localStorage?: unknown; fetch: typeof fetch };
const real = { storage: g.localStorage, fetch: g.fetch };
beforeAll(() => LazyDockCards.preload());
beforeAll(() => {
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
});
afterAll(() => { g.localStorage = real.storage; });

const order = (out: string, ...marks: string[]) => marks.map((m) => out.indexOf(m));
const ascending = (at: number[]) => at.every((v, i) => v >= 0 && (i === 0 || v > at[i - 1]!));

interface Node { nodeName: string; childNodes: Node[]; getAttribute?: (k: string) => string | null }
/** The open-on-demand menu (not its button) labelled `label`. */
function menuOf(box: HTMLElement, label: string): HTMLElement | null {
  const find = (n: Node): Node | null => {
    if (n.nodeName !== "BUTTON" && n.getAttribute?.("aria-label") === label) return n;
    for (const c of n.childNodes) { const hit = find(c); if (hit) return hit; }
    return null;
  };
  return find(box as unknown as Node) as unknown as HTMLElement | null;
}

test("docked: title row, headline, then the cost line", () => {
  const out = renderToStaticMarkup(createElement(ChatDock, { docked: true, ...data }));
  expect(ascending(order(out, "Customize widgets", "text-lg", 'id="dock-session"'))).toBe(true);
});

test("on a phone the headline comes first, the cost line under it, Customize widgets below the tiles", () => {
  const out = renderToStaticMarkup(createElement(ChatDock, { docked: false, ...data }));
  expect(ascending(order(out, "text-lg", 'id="dock-session"', 'id="dock-notes"', "Customize widgets"))).toBe(true);
});

test("a card's menu hides it, and Undo puts it back as it was", async () => {
  const restore = installTinyDom();
  // Toasts land in the one shared region; here it is a box the test can read.
  const notices = tinyBox();
  const doc = document as unknown as { getElementById: (id: string) => HTMLElement | null };
  const byId = doc.getElementById;
  doc.getElementById = (id) => (id === TOASTER_ID ? notices : null);
  forgetReads();
  store.set(DOCK_KEPT_KEY, "needs"); // shown also with nothing waiting
  // Nothing answers while the menu is used. Each read is failed at the end: the page's shared stores wait for the one on
  // its way, so one left unanswered would keep every later test file of this process waiting.
  const held: ((e: Error) => void)[] = [];
  g.fetch = (() => new Promise((_, reject) => held.push(reject))) as unknown as typeof fetch;
  const box = tinyBox();
  const root = createRoot(box);
  try {
    flushSync(() => root.render(createElement(ChatDock, { docked: true, ...data })));
    await Bun.sleep(30);
    const menu = menuOf(box, "Actions for Notes")!;
    flushSync(() => press(menu, "Hide"));
    expect(store.get(DOCK_HIDDEN_KEY)).toBe("notes");
    expect(notices.textContent).toContain("Notes hidden");
    expect(menuOf(box, "Actions for Notes")).toBeNull();
    expect(menuOf(box, "Actions for Needs you")!.textContent).toContain("Move"); // drawn, with a menu
    expect(menuOf(box, "Actions for Needs you")!.textContent).not.toContain("Hide");
    flushSync(() => press(notices, "Undo"));
    expect(store.has(DOCK_HIDDEN_KEY)).toBe(false);
    expect(store.get(DOCK_KEPT_KEY)).toBe("needs");
    expect(notices.textContent).not.toContain("Notes hidden");
  } finally {
    flushSync(() => root.unmount());
    for (const fail of held) fail(new Error("the test is over"));
    await Bun.sleep(20); // React's own scheduled work needs the page
    g.fetch = real.fetch;
    doc.getElementById = byId;
    restore();
    forgetReads();
  }
});

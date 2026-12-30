import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { GoBackConfirm, UpdateBackView } from "../src/web/components/update.back.tsx";
import { UpdateChip } from "../src/web/components/update.card.tsx";
import { UpdateDialog } from "../src/web/components/update.dialog.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { beginUpdate, dismissUpdate, resetUpdateStore } from "../src/web/lib/update.client.ts";
import { LATER_KEY, OPEN_GUARD_MS } from "../src/web/lib/update.dialog.ts";
import { installTinyDom, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

// The dialog drawn and pressed in the tiny page: it has no events, selectors or focus of its own, so this file gives it
// what these tests read, and calls the handlers React put on the elements.

interface Node { childNodes: Node[]; nodeName: string; textContent: string; getAttribute(k: string): string | null; contains(n: Node | null): boolean; focus(): void }
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const propsOf = (n: Node) => (Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] ?? {}) as Record<string, (e: object) => void>;
const buttons = (n: Node) => all(n).filter((c) => c.nodeName === "BUTTON");

/** A run that is over, so the page stops asking about it. */
const ENDED = { phase: "rolled-back", step: "x", done: 0, total: null, from: "3.36.0", to: "3.35.0", pid: 1, supervised: true, kind: "back" };
const realFetch = globalThis.fetch;
const kept = new Map<string, string>();
let posts: unknown[] = [];
let focused: Node | null = null;
const roots: Root[] = [];
const undo: (() => void)[] = [];

beforeAll(() => {
  undo.push(installTinyDom(), stubDialog());
  const proto = Object.getPrototypeOf(tinyBox()) as Record<string, unknown>;
  const old = { focus: Object.getOwnPropertyDescriptor(proto, "focus"), querySelector: proto.querySelector, querySelectorAll: proto.querySelectorAll };
  proto.focus = function (this: Node) { focused = this; };
  proto.querySelector = function (this: Node, s: string) { return s === "[data-primary]" ? all(this).find((c) => c.getAttribute?.("data-primary") === "") ?? null : null; };
  proto.querySelectorAll = function (this: Node, s: string) { return s.startsWith("a[href]") ? buttons(this) : []; };
  undo.push(() => {
    if (old.focus) Object.defineProperty(proto, "focus", old.focus);
    else delete proto.focus;
    Object.assign(proto, { querySelector: old.querySelector, querySelectorAll: old.querySelectorAll });
  });
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } });
});
beforeEach(() => {
  posts = [];
  focused = null;
  kept.clear();
  resetSession();
  resetUpdateStore();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = String(url);
    if (init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      return Response.json({ run: ENDED });
    }
    if (path.includes("/api/session")) return Response.json({ write: true, local: true, token: "t", version: "3.35.0" }); // test-only token
    if (path.includes("/api/update/run")) return Response.json({ run: posts.length ? ENDED : null, supervised: true, openShells: 0 });
    return Response.json({ current: "3.35.0", latest: "3.36.0", newer: true, install: { ok: true } });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
  Object.assign(document, { activeElement: null }); // the tiny page is shared with the test files after this one
});
afterAll(async () => {
  await Bun.sleep(20); // React's last scheduled work still needs the tiny page
  globalThis.fetch = realFetch;
  resetSession();
  resetUpdateStore();
  delete (globalThis as { localStorage?: unknown }).localStorage;
  for (const u of undo.reverse()) u();
});

function draw(el: React.ReactNode): Node {
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  flushSync(() => root.render(el));
  return box as unknown as Node;
}

test("opens on Update now, keeps Tab inside, ignores an early Esc or click, then Esc means Later", async () => {
  const box = draw(<UpdateDialog />);
  await Bun.sleep(1300); // the settle after a page load, then one look
  flushSync(() => {});
  const dialog = all(box).find((n) => n.nodeName === "DIALOG")!;
  const [later, now] = buttons(dialog);
  expect(now!.textContent).toBe("Update now");
  expect(focused).toBe(now!);

  const tab = (active: Node) => {
    Object.assign(document, { activeElement: active });
    let stopped = false;
    propsOf(dialog).onKeyDown!({ key: "Tab", shiftKey: false, currentTarget: dialog, preventDefault: () => { stopped = true; } });
    return stopped;
  };
  expect(tab(now!)).toBe(true);
  expect(focused).toBe(later!);
  Object.assign(document, { activeElement: null });

  const swallowed: string[] = [];
  const event = (name: string, key?: string) => ({ key, preventDefault: () => swallowed.push(name), stopPropagation() {} });
  propsOf(dialog).onClickCapture!(event("click"));
  propsOf(dialog).onKeyDownCapture!(event("enter", "Enter"));
  propsOf(dialog).onKeyDownCapture!(event("letter", "a"));
  propsOf(dialog).onCancel!({ preventDefault() {} });
  expect(swallowed).toEqual(["click", "enter"]);
  expect(kept.has(LATER_KEY)).toBe(false);

  await Bun.sleep(OPEN_GUARD_MS);
  propsOf(dialog).onClickCapture!(event("late click"));
  expect(swallowed).toEqual(["click", "enter"]);
  flushSync(() => propsOf(dialog).onCancel!({ preventDefault() {} }));
  expect(JSON.parse(kept.get(LATER_KEY)!).version).toBe("3.36.0");
  expect(all(box).some((n) => n.nodeName === "DIALOG")).toBe(false);
});

/** The chip drawn with the offer, its panel standing in as open: the tiny page has no popovers, so `closest` answers for it. */
async function openChip(o: { focusInPanel: boolean }) {
  const box = draw(<UpdateChip />);
  await Bun.sleep(30);
  flushSync(() => {});
  const calls = { hidden: 0, open: true };
  const elsewhere = {};
  const panel = { matches: () => calls.open, hidePopover: () => { calls.hidden++; calls.open = false; }, contains: (n: unknown) => n !== elsewhere };
  const content = all(box).find((n) => n.getAttribute?.("class")?.startsWith("w-72"))! as unknown as { closest: () => unknown };
  content.closest = () => panel;
  Object.assign(document, { activeElement: o.focusInPanel ? {} : elsewhere });
  return { box, calls, chip: buttons(box)[0]! };
}

/** A run that stays under way: each look answers with more downloaded. */
function downloading(): void {
  const base = globalThis.fetch;
  let done = 0;
  const run = () => ({ ...ENDED, phase: "downloading", kind: "update", done: (done += 10), total: 100, to: "3.36.0" });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return Response.json({ run: run() });
    if (String(url).includes("/api/update/run")) return Response.json({ run: done ? run() : null, supervised: true, openShells: 0 });
    return base(url, init);
  }) as unknown as typeof fetch;
}

test("a confirmed run closes the chip's panel once, and the focus it held goes to the chip", async () => {
  downloading();
  const { calls, chip } = await openChip({ focusInPanel: true });
  void beginUpdate(); // it follows the run until the end, so it is not waited for
  await Bun.sleep(30);
  flushSync(() => {});
  await Bun.sleep(30);
  expect(calls.hidden).toBe(1);
  expect(focused).toBe(chip);
  expect(chip.textContent).toContain("Updating to 3.36.0 · ");

  calls.open = true; // he opens it again while the run goes on
  const before = chip.textContent;
  await Bun.sleep(1100);
  flushSync(() => {});
  expect(chip.textContent).not.toBe(before);
  expect(calls.hidden).toBe(1);
  flushSync(() => dismissUpdate());
});

test("closing the panel leaves the focus in the message box", async () => {
  downloading();
  const { calls } = await openChip({ focusInPanel: false });
  void beginUpdate();
  await Bun.sleep(30);
  flushSync(() => {});
  await Bun.sleep(30);
  expect(calls.hidden).toBe(1);
  expect(focused).toBeNull();
  flushSync(() => dismissUpdate());
});

test("a refused start leaves the panel open, and so does a run that was already under way", async () => {
  const base = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) =>
    init?.method === "POST" ? Response.json({ error: "an update is already running" }, { status: 409 }) : base(url, init)) as unknown as typeof fetch;
  const refused = await openChip({ focusInPanel: true });
  await beginUpdate();
  flushSync(() => {});
  await Bun.sleep(30);
  expect(refused.calls.hidden).toBe(0);
  expect(all(refused.box).map((n) => n.textContent).join()).toContain("an update is already running");
  flushSync(() => dismissUpdate());

  globalThis.fetch = base;
  resetUpdateStore();
  downloading();
  await (globalThis.fetch as typeof fetch)("/api/update", { method: "POST" }); // a run started from elsewhere
  const loaded = await openChip({ focusInPanel: true });
  await Bun.sleep(30);
  expect(loaded.chip.textContent).toContain("Updating to 3.36.0");
  expect(loaded.calls.hidden).toBe(0);
  flushSync(() => dismissUpdate());
});

test("confirming Go back twice sends one POST", async () => {
  const box = draw(<GoBackConfirm open to="3.35.0" from="3.36.0" openShells={0} onClose={() => {}} />);
  const element = box as unknown as HTMLElement;
  press(element, "Go back to 3.35.0");
  press(element, "Go back to 3.35.0");
  await Bun.sleep(30);
  expect(posts).toEqual([{ to: "previous" }]);
});

test("Settings: Go back to the version asks first, and its confirm button says the same", async () => {
  const view = { current: "3.35.0", latest: "3.35.0", newer: false, url: "", install: { ok: true }, previous: { version: "3.34.0", ready: true } };
  const store = { run: null, watching: false, starting: false, error: null, openShells: 0, supervised: true };
  const box = draw(<UpdateBackView view={view} store={store} mayAct />);
  const asked = () => all(box).find((n) => n.nodeName === "DIALOG") as unknown as (HTMLDialogElement | undefined);
  expect(!!asked()?.open).toBe(false);
  flushSync(() => press(box as unknown as HTMLElement, "Go back to 3.34.0"));
  const question = asked()!;
  expect(question.open).toBe(true);
  expect(question.textContent).toContain("Go back to 3.34.0?");
  expect(posts).toEqual([]);
  press(question, "Go back to 3.34.0");
  press(question, "Go back to 3.34.0");
  await Bun.sleep(30);
  expect(posts).toEqual([{ to: "previous" }]);
});

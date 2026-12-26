import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { useEffect, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { DetailWindow } from "../src/web/components/detail.window.tsx";
import { Keep, KEPT_HIDDEN } from "../src/web/components/keep.tsx";
import { Summary } from "../src/web/components/workspace.dock.since.tsx";
import { useSuggestions } from "../src/web/components/workspace.suggest.tsx";
import { holdNotice, useNotice, type Notice } from "../src/web/lib/agent.write.ts";
import { useQuoteInsert } from "../src/web/lib/chat.page.use.ts";
import { useKeyEffect } from "../src/web/lib/key.effect.use.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { QUOTE_EVENT } from "../src/web/lib/selection.actions.ts";
import { useShellTail } from "../src/web/lib/shells.client.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { useNewChatAgent } from "../src/web/lib/workspace.agent.use.ts";
import { useChanges } from "../src/web/lib/workspace.changes.ts";
import { useTreeState } from "../src/web/lib/workspace.tree.ts";
import { useWorkerLog } from "../src/web/lib/workspace.workers.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// T-1774: a page held hidden and shown again runs its effects anew; nothing on it goes back to its first value.

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
/** When true, nothing is answered any more: what is on the page then was held. */
let hang = false;
function answer(url: string): Promise<Response> {
  if (hang) return new Promise(() => {});
  const [path, query = ""] = url.split("?") as [string, string?];
  if (path.includes("/changes")) return Promise.resolve(json({ available: true, entries: [{ id: "e1", at: 2, files: [] }], next: null }));
  if (path.includes("/shells/")) return Promise.resolve(json({ text: "tail line", truncated: false }));
  if (query.includes("dir=src") || path.endsWith("/src")) return Promise.resolve(json({ items: [{ name: "a.ts", path: "src/a.ts", kind: "file" }], next: null }));
  if (path.includes("/files") || path.includes("/tree") || path.includes("/list")) return Promise.resolve(json({ items: [{ name: "src", path: "src", kind: "dir" }], next: null }));
  if (path.includes("subagent") || path.includes("workers")) return Promise.resolve(json({ log: null }));
  return Promise.resolve(json({ divisions: [], token: "t", write: true }));
}

class QuietSocket { readyState = 0; send() {} close() {} addEventListener() {} removeEventListener() {} }
type Proto = Record<string, unknown>;

let restore = (): void => undefined;
let box: HTMLElement;
let root: Root;
const old = { fetch: globalThis.fetch, socket: globalThis.WebSocket, storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage") };

/** The page stub's own element methods, put back after: other files share the stub. */
const patched = ["closest", "focus", "querySelectorAll", "querySelector", "showModal", "close"];
let own: (PropertyDescriptor | undefined)[] = [];
const elementProto = () => Object.getPrototypeOf(tinyBox()) as Proto;

beforeAll(() => {
  restore = installTinyDom();
  own = patched.map((k) => Object.getOwnPropertyDescriptor(elementProto(), k));
  Object.assign(window.location, { hostname: "localhost" });
  Object.assign(Object.getPrototypeOf(tinyBox()) as Proto, { closest: () => null, focus: () => {}, querySelectorAll: () => [] });
  const saved = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k), key: () => null, length: 0 } });
  // The page stub's own listeners do nothing; the quote test needs ones that hear.
  const bus = new EventTarget();
  for (const k of ["addEventListener", "removeEventListener", "dispatchEvent"] as const) Object.assign(window, { [k]: bus[k].bind(bus) });
  globalThis.fetch = ((input: string | URL | Request) => answer(String(input))) as typeof fetch;
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
});
afterAll(async () => {
  await Bun.sleep(20);
  closeManagersSocket();
  globalThis.fetch = old.fetch;
  globalThis.WebSocket = old.socket;
  patched.forEach((k, i) => { if (own[i]) Object.defineProperty(elementProto(), k, own[i]); else Reflect.deleteProperty(elementProto(), k); });
  resetStore();
  restore();
  if (old.storage) Object.defineProperty(globalThis, "localStorage", old.storage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});
beforeEach(() => { hang = false; box = tinyBox(); root = createRoot(box); });
afterEach(async () => { flushSync(() => root.unmount()); await Bun.sleep(1); });

const settle = async () => { for (let i = 0; i < 5; i++) await Bun.sleep(2); flushSync(() => {}); };
const draw = async (id: string | null, children: ReactNode, max = 1) => { flushSync(() => root.render(<Keep id={id} max={max}>{children}</Keep>)); await settle(); };
/** Draws `use()` in a kept page, hides it and shows it again with nothing answering; returns the reader of its latest value. */
async function leaveAndReturn<T>(use: () => T, before: (now: () => T) => void | Promise<void> = () => {}) {
  let value!: T;
  function Probe() { value = use(); return null; }
  const page = <Probe />;
  const now = () => value;
  await draw("a", page);
  await before(now);
  await settle();
  const left = value;
  await draw(null, null);
  hang = true;
  await draw("a", page);
  return { left, now };
}

describe("what was on the page stays", () => {
  test("useKeyEffect runs on mount and on a new key only", async () => {
    let runs = 0;
    function Probe({ k }: { k: string }) { useKeyEffect(() => { runs++; }, [k]); return null; }
    const page = <Probe k="x" />;
    await draw("a", page);
    await draw(null, null);
    await draw("a", page);
    expect(runs).toBe(1);
    await draw("a", <Probe k="y" />);
    expect(runs).toBe(2);
  });

  test("the file tree keeps its open folders", async () => {
    const { now } = await leaveAndReturn(() => useTreeState("/work/shop"), async (tree) => { flushSync(() => tree().expand("src", true)); });
    expect([...now().open]).toEqual(["src"]);
    expect(now().dirs[""]!.items.map((i) => i.name)).toEqual(["src"]);
    expect(now().rows.some((r) => r.type === "status" && r.kind === "loading")).toBe(false);
  });

  test("the change history stays listed", async () => {
    const { now } = await leaveAndReturn(() => useChanges("r1"));
    expect(now().list).toBeDefined();
    expect(now().entries.map((e) => e.id)).toEqual(["e1"]);
  });

  test("the picked agent of a new chat stays", async () => {
    const { left, now } = await leaveAndReturn(() => useNewChatAgent("/work/shop", "claude"), (a) => { flushSync(() => a().pick("manager")); });
    expect(left.agent).toBe("manager");
    expect(now().agent).toBe("manager");
  });

  test("suggestions from the shells stay", async () => {
    let say: (f: object) => void = () => {};
    const socket = { on: (_: string, fn: (f: object) => void) => { say = fn; return () => {}; } } as unknown as ManagersSocket;
    const inputs = { detect: null, previews: [], shells: [{ id: "s1", state: "running", command: null }] as never };
    const { left, now } = await leaveAndReturn(() => useSuggestions(socket, "/work/shop", true, inputs), () => { flushSync(() => say({ id: "s1", hint: { kind: "error", text: "boom", file: "a.ts", line: 3 } })); });
    expect(left.items.length).toBeGreaterThan(0);
    expect(now().items).toEqual(left.items);
  });

  test("a shell's tail and a worker's log do not flash back to loading", async () => {
    const tail = await leaveAndReturn(() => useShellTail("m1", "t1", true));
    expect(tail.now().tail).not.toBeNull();
    hang = false;
    const worker = await leaveAndReturn(() => useWorkerLog("m1", "t1", "1"));
    expect(worker.now().state).toBe("ready");
  });

  test("a notice stays, and one handed over while away is shown", async () => {
    const first: Notice = { tone: "success", text: "Saved" };
    function Probe() { const [n] = useNotice("/p", "/p"); return <p>{n?.text}</p>; }
    const page = <Probe />;
    holdNotice(first, "/p");
    await draw("a", page);
    await draw(null, null);
    await draw("a", page);
    expect(box.textContent).toBe("Saved");
    await draw(null, null);
    holdNotice({ tone: "info", text: "Later" }, "/p");
    await draw("a", page);
    expect(box.textContent).toBe("Later");
  });
});

test("a summary being written is not stopped by hiding its page, only by removing the card", async () => {
  type El = { parentNode: El | null; getAttribute?: (k: string) => string | null; childNodes: El[]; nodeName: string };
  const proto = Object.getPrototypeOf(tinyBox()) as Proto;
  proto.closest = function (this: El) {
    for (let n: El | null = this; n; n = n.parentNode) if (n.getAttribute?.(KEPT_HIDDEN) === "") return n;
    return null;
  };
  let signal: AbortSignal | undefined;
  const real = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).includes("/summary")) return answer(String(input));
    signal = init!.signal!;
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  try {
    const page = <Summary from={0} onAsk={() => {}} />;
    await draw("a", page);
    const find = (n: El): El | undefined => (n.nodeName === "BUTTON" ? n : n.childNodes.map(find).find(Boolean));
    const button = find(box as unknown as El)!;
    const props = (Object.entries(button).find(([k]) => k.startsWith("__reactProps$")) as unknown as [string, { onClick: () => void }])[1];
    flushSync(() => props.onClick());
    await settle();
    await draw(null, null);
    expect(signal!.aborted).toBe(false);
    await draw("a", page);
    await draw("a", null);
    expect(signal!.aborted).toBe(true);
  } finally { globalThis.fetch = real; proto.closest = () => null; }
});

describe("two pages held", () => {
  test("only the one on screen answers a quote, and it stands first", async () => {
    const got: string[] = [];
    function Page({ name }: { name: string }) {
      const [insert] = useQuoteInsert();
      useEffect(() => { if (insert) got.push(`${name}:${"text" in insert ? insert.text : ""}`); }, [insert?.n]);
      return <p id="workspace-composer">{name}</p>;
    }
    const a = <Page name="chat" />, b = <Page name="central" />;
    const quote = (text: string) => { flushSync(() => window.dispatchEvent(new CustomEvent(QUOTE_EVENT, { detail: text }))); };
    await draw("a", a, 2);
    await draw("b", b, 2);
    quote("one");
    await settle();
    expect(got).toEqual(["central:one"]);
    expect(box.textContent).toBe("centralchat");
    await draw("a", a, 2);
    expect(box.textContent).toBe("chatcentral");
    quote("two");
    await settle();
    expect(got.filter((g) => g.endsWith("two"))).toEqual(["chat:two"]);
  });

  test("a details window left open comes back as an open window, never a closed one that still blocks", async () => {
    const proto = Object.getPrototypeOf(tinyBox()) as Proto;
    const dialogs = new Set<{ open?: boolean; close: () => void }>();
    proto.showModal = function (this: { open?: boolean; close: () => void }) { this.open = true; dialogs.add(this); };
    proto.close = function (this: { open?: boolean }) { this.open = false; };
    proto.querySelectorAll = (q: string) => (q === "dialog[open]" ? [...dialogs].filter((d) => d.open) : []);
    proto.querySelector = () => null;
    try {
      const page = <DetailWindow open onClose={() => {}} title="Task">body</DetailWindow>;
      await draw("a", page);
      expect([...dialogs].map((d) => d.open)).toEqual([true]);
      await draw(null, null);
      expect([...dialogs].map((d) => d.open)).toEqual([false]);
      expect(box.textContent).toContain("body");
      await draw("a", page);
      expect([...dialogs].map((d) => d.open)).toEqual([true]);
    } finally { proto.querySelectorAll = () => []; }
  });
});

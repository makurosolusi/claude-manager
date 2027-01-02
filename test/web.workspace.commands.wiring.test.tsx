import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { NewChat } from "../src/web/components/workspace.new.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { forgetManagers } from "../src/web/lib/managers.list.shared.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { PAGE_ID } from "../src/web/lib/voice.client.ts";
import { WorkspacePage } from "../src/web/pages/workspace.page.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// T-2054: a typed command in the real chat page and the real new-chat page.

const chat = { id: "c1", cwd: "/work/shop", name: "Ship the shop", agent: "manager", mode: "chat", status: "waiting", pid: 41, createdAt: "2026-12-26T10:00:00.000Z", restarts: [], transcriptPath: null };
const EFFORT_POST = "/api/managers/c1/effort";
/** What typing in the chat sends by itself (`warmAtOnce`), whatever the command is: not among `posts`. */
const WARM_UP = JSON.stringify({ do: "ready", managerId: "c1", page: PAGE_ID, turn: 0 });

type Node = { nodeName: string; childNodes: Node[]; textContent: string; getAttribute?: (k: string) => string | null } & Record<string, unknown>;
type Proto = Record<string, unknown>;

let restore = (): void => undefined;
let box: HTMLElement;
let root: Root;
let posts: string[] = [];
let effortStatus = 200;
/** The name the host has taken; "" = it refuses one. */
let renamed = "";
let phone = false;
/** The elements `openOption` clicked. */
let clicked: Node[] = [];
const saved = new Map<string, string>();
let writes: string[] = [];
let warn: ReturnType<typeof spyOn>;
const old = { fetch: globalThis.fetch, socket: globalThis.WebSocket, observer: globalThis.MutationObserver, storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"), media: undefined as unknown };
const patched = ["getClientRects", "children", "querySelector", "click", "isConnected", "focus", "hidePopover", "closest"];
let own: (PropertyDescriptor | undefined)[] = [];
const elementProto = () => Object.getPrototypeOf(tinyBox()) as Proto;

const all = (match: (n: Node) => boolean, n: Node = box as unknown as Node): Node[] => [...(match(n) ? [n] : []), ...n.childNodes.flatMap((c) => all(match, c))];
const attr = (n: Node, k: string) => n.getAttribute?.(k) ?? null;

const answer = (input: string, init?: RequestInit): Promise<Response> => {
  const path = input.split("?")[0]!;
  if (path === "/api/session") return Promise.resolve(Response.json({ token: "t", write: true }));
  if (init?.method === "POST") {
    if (!(path === "/api/quick" && init.body === WARM_UP)) posts.push(path);
    if (path === "/api/managers/c1/rename" && renamed) return Promise.resolve(Response.json({ manager: { ...chat, name: renamed } }));
    return Promise.resolve(path === EFFORT_POST && effortStatus === 200 ? Response.json({ manager: { ...chat, effort: "high" }, applied: "live" }) : Response.json({ error: "busy" }, { status: 409 }));
  }
  if (path === "/api/managers/c1") return Promise.resolve(Response.json({ manager: chat, approvals: [], events: [{ type: "user", id: "u1", text: "Please ship the shop", at: chat.createdAt }], health: [], workers: [] }));
  if (path === "/api/managers") return Promise.resolve(Response.json({ managers: [renamed ? { ...chat, name: renamed } : chat] }));
  if (path === "/api/workspace/roots") return Promise.resolve(Response.json({ roots: [{ id: "/work/shop", name: "shop" }] }));
  return Promise.resolve(Response.json({ error: `no fixture for ${path}` }, { status: 404 }));
};

beforeAll(() => {
  restore = installTinyDom();
  own = patched.map((k) => Object.getOwnPropertyDescriptor(elementProto(), k));
  Object.assign(window.location, { hostname: "localhost" });
  old.media = window.matchMedia;
  Object.assign(window, { matchMedia: () => ({ matches: phone, addEventListener() {}, removeEventListener() {} }) });
  globalThis.matchMedia = window.matchMedia;
  Object.assign(globalThis, { innerWidth: 1280, innerHeight: 800 });
  Object.assign(elementProto(), {
    getClientRects: () => [], isConnected: true, focus: () => {}, setSelectionRange: () => {}, hidePopover: () => {}, closest: () => null,
    // Only what `openOption` asks for; every other query finds nothing, as before.
    querySelector(this: Node, selector: string) {
      const name = /^\[data-chat-option="(\w+)"\]$/.exec(selector)?.[1];
      return name ? (all((n) => attr(n, "data-chat-option") === name, this)[0] ?? null) : null;
    },
    click(this: Node) { clicked.push(this); },
  });
  Object.defineProperty(elementProto(), "children", { configurable: true, get(this: { childNodes: { nodeType: number }[] }) { return this.childNodes.filter((c) => c.nodeType === 1); } });
  globalThis.MutationObserver = window.ResizeObserver as unknown as typeof MutationObserver;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => answer(String(input), init)) as typeof fetch;
  globalThis.WebSocket = class { readyState = 0; send() {} close() {} addEventListener() {} removeEventListener() {} } as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { writes.push(`${k}=${v}`); saved.set(k, v); }, removeItem: (k: string) => void saved.delete(k), key: () => null, length: 0 } });
});
afterAll(async () => {
  await Bun.sleep(20);
  closeManagersSocket();
  resetSession();
  globalThis.fetch = old.fetch;
  globalThis.WebSocket = old.socket;
  globalThis.MutationObserver = old.observer;
  patched.forEach((k, i) => { if (own[i]) Object.defineProperty(elementProto(), k, own[i]); else Reflect.deleteProperty(elementProto(), k); });
  Object.assign(window, { matchMedia: old.media });
  Reflect.deleteProperty(globalThis, "innerWidth");
  Reflect.deleteProperty(globalThis, "innerHeight");
  restore();
  if (old.storage) Object.defineProperty(globalThis, "localStorage", old.storage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});
beforeEach(() => {
  setCurrentLang("en");
  posts = []; clicked = []; writes = []; saved.clear(); effortStatus = 200; renamed = ""; phone = false;
  warn = spyOn(console, "warn").mockImplementation(() => {});
  forgetManagers();
  box = tinyBox();
  root = createRoot(box);
});
afterEach(async () => {
  flushSync(() => root.unmount());
  resetStore();
  warn.mockRestore();
  window.location.hash = "";
  await Bun.sleep(5);
});

const settle = async () => { for (let i = 0; i < 8; i++) await Bun.sleep(2); flushSync(() => {}); };
const draw = async (node: ReactNode) => { flushSync(() => root.render(node)); await settle(); };
const area = () => {
  const el = all((n) => n.nodeName === "TEXTAREA" && attr(n, "id") === "workspace-composer")[0]!;
  return Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))![1] as { value: string; onChange: (e: object) => void; onKeyDown: (e: object) => void };
};
const enter = async (value: string) => {
  flushSync(() => area().onChange({ target: { value } }));
  await settle();
  flushSync(() => area().onKeyDown({ key: "Enter", nativeEvent: {}, preventDefault() {} }));
  await settle();
};
const REMEMBERED = "cm.workspace.effort./work/shop";
const effortWrites = () => writes.filter((w) => w.endsWith("=high") || w.endsWith("=low"));

const livePage = async () => {
  window.location.hash = "#/workspace?root=%2Fwork%2Fshop&chat=c1";
  await draw(createElement(WorkspacePage, { params: new URLSearchParams("root=/work/shop&chat=c1") }));
};
const newPage = () => draw(createElement(NewChat, { root: { id: "/work/shop", name: "shop" } as never, agent: "claude", readOnly: false, onAgent: () => {}, onChat: () => {} }));

describe("/effort high and Enter", () => {
  test("in a live chat: one effort write, no message, the pick remembered", async () => {
    await livePage();
    await enter("/effort high");
    expect(posts).toEqual([EFFORT_POST]);
    expect(area().value).toBe("");
    expect(effortWrites()).toHaveLength(1);
    expect(effortWrites()[0]).toEndWith("=high");
  });

  test("a refused write leaves the remembered pick as it was", async () => {
    await livePage();
    await enter("/effort high");
    const [key] = effortWrites()[0]!.split("=");
    saved.set(key!, "low");
    writes = []; posts = []; effortStatus = 409;
    await enter("/effort high");
    expect(posts).toEqual([EFFORT_POST]);
    expect(writes.filter((w) => w.startsWith(`${key}=`))).toEqual([]);
    expect(saved.get(key!)).toBe("low");
    expect(key).toContain(REMEMBERED.split(".").at(-1)!);
  });

  test("on the new-chat page: the pick is set once, nothing is posted", async () => {
    await newPage();
    await enter("/effort high");
    expect(posts).toEqual([]);
    expect(area().value).toBe("");
    expect(effortWrites()).toHaveLength(1);
    expect(all((n) => attr(n, "data-chat-option") === "effort").map((n) => attr(n, "aria-label"))).toEqual(["Effort: High"]);
  });
});

describe("/rename", () => {
  test("the header shows the new name as soon as the line does; a refused one keeps the old", async () => {
    const shown = () => all((n) => n.nodeName === "#text").filter((n) => String((n as { data?: string }).data ?? n.textContent) === "Toko").length;
    await livePage();
    await enter("/rename Toko");
    expect(shown()).toBe(0);
    renamed = "Toko";
    await enter("/rename Toko");
    expect(posts).toHaveLength(2);
    expect(box.textContent).toContain('Chat renamed to "Toko".');
    expect(shown()).toBeGreaterThan(0);
  });
});

describe("a new chat puts the cursor in its box", () => {
  /** The ids `focus` was called on while `at` held it. */
  const focused = async (at: unknown, go: () => Promise<void> = newPage) => {
    const proto = elementProto();
    const before = proto.focus;
    const ids: (string | null)[] = [];
    proto.focus = function (this: Node) { ids.push(attr(this, "id")); };
    Object.assign(document, { activeElement: at });
    const find = document.getElementById;
    document.getElementById = ((id: string) => all((n) => attr(n, "id") === id)[0] ?? null) as never;
    try { await go(); } finally { proto.focus = before; document.getElementById = find; Object.assign(document, { activeElement: null }); }
    return ids.filter((id) => id === "workspace-composer").length;
  };
  const element = (newChat: boolean) => ({ matches: (s: string) => newChat && s === "[data-new-chat]" });

  test("after New chat, or with the focus nowhere", async () => {
    expect(await focused(element(true))).toBe(1);
  });
  test("after /clear in a chat, whose box is gone", async () => {
    await livePage();
    expect(await focused(null, async () => {
      await enter("/clear");
      expect(window.location.hash).toBe("#/workspace?root=%2Fwork%2Fshop");
      await draw(createElement(WorkspacePage, { params: new URLSearchParams("root=/work/shop") }));
    })).toBeGreaterThan(0);
  });
  test("not while he is elsewhere on the page, and not on a touch screen", async () => {
    expect(await focused(element(false))).toBe(0);
    flushSync(() => root.render(null));
    phone = true;
    expect(await focused(null)).toBe(0);
  });
});

describe("/effort alone opens the real picker", () => {
  for (const [where, isPhone, page] of [["live chat, wide", false, livePage], ["live chat, phone", true, livePage], ["new chat, wide", false, newPage], ["new chat, phone", true, newPage]] as const) {
    test(where, async () => {
      phone = isPhone;
      await page();
      await enter("/effort");
      expect(clicked).toHaveLength(1);
      // The phone's trigger is the invisible parked one; the wide row's is the visible button.
      expect(attr(clicked[0]!, "aria-hidden") === "true").toBe(isPhone);
      const panel = all((n) => attr(n, "id") === attr(clicked[0]!, "popoverTarget"))[0]!;
      expect(attr(panel, "aria-label")).toBe("Choose how hard Claude thinks");
      expect([posts, area().value]).toEqual([[], ""]);
    });
  }
});

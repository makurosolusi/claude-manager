// T-1192, T-2106: "Ask" in the row of an item that waits points a chat's message box at it; what was asked before stays in the row.
// The real row is mounted against a made-up server. The box itself: needs.ask.box.test.tsx.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedAsk, NeedItem, NeedKind } from "../src/needs/needs.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { NeedsActions } from "../src/web/components/needs.act.tsx";
import { NeedRowView } from "../src/web/components/needs.row.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { getFocusPick, setFocusPick } from "../src/web/lib/companion.focus.ts";
import { askNeed, forgetAsks } from "../src/web/lib/needs.ask.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const chat = (id: string, name: string, cwd: string, hour: number, over: object = {}) =>
  ({ id, name: `${name} work`, callName: name, cwd, status: "idle", createdAt: "2026-12-01T00:00:00Z", lastEventAt: `2026-12-20T0${hour}:00:00Z`, ...over }) as unknown as ManagerRow;
const CHATS = [chat("m1", "parrot", "/p/shop", 1), chat("m2", "otter", "/p/blog", 5, { name: "Fix the feed" }), chat("m3", "heron", "/p/shop", 2), chat("m4", "gone", "/p/shop", 9, { status: "exited" })];
const item = (kind: NeedKind, over: Partial<NeedItem> = {}): NeedItem =>
  ({ key: `${kind}:1`, keys: [`${kind}:1`], kind, at: 1, managerId: "m1", taskId: null, title: "May I start?", detail: "It costs money.", tone: "warning", canSnooze: false, ...over });
const actions: NeedsActions = { busy: new Set(), act: () => { throw new Error("asking must not act on the item"); }, answerAll: () => {}, later: () => {}, back: () => {}, undoClosed: () => {}, said: [] };

interface Node { childNodes: Node[]; nodeName: string; textContent: string; attributes?: Map<string, string> }
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const propsOf = (n: Node) => (Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] ?? {}) as Record<string, ((e: unknown) => void) | undefined>;

let asked: { path: string; body: unknown }[] = [];
let reply: (path: string) => Response = () => Response.json({});
const realFetch = globalThis.fetch;
const roots: Root[] = [];
let restore = () => {};

beforeAll(() => { restore = installTinyDom(); });
beforeEach(() => {
  asked = [];
  location.hash = "";
  setFocusPick(null);
  forgetAsks();
  resetSession();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = String(url);
    if (path.includes("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
    asked.push({ path, body: JSON.parse(String(init?.body)) });
    return reply(path);
  }) as unknown as typeof fetch;
});
afterEach(() => { flushSync(() => { for (const r of roots.splice(0)) r.unmount(); }); reply = () => Response.json({}); setFocusPick(null); setCurrentLang("en"); });
afterAll(async () => { await Bun.sleep(20); location.hash = ""; globalThis.fetch = realFetch; resetSession(); restore(); });

function mount(it: NeedItem, over: { chats?: ManagerRow[]; open?: string; readOnly?: boolean; onLeave?: () => void } = {}) {
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  const draw = (next: NeedItem) => flushSync(() => root.render(<NeedRowView row={{ item: next, buttons: [] }} now={2} readOnly={false} actions={actions} requests={[]} chats={CHATS} {...over} />));
  draw(it);
  const nodes = () => all(box as unknown as Node);
  const buttons = () => nodes().filter((n) => n.nodeName === "BUTTON");
  // By its words, or by its title when it is an icon alone (Ask).
  const find = (label: string) => buttons().find((n) => n.textContent === label || n.attributes?.get("title") === label);
  const press = (label: string) => {
    const b = find(label);
    if (!b) throw new Error(`no button "${label}" in: ${box.textContent}`);
    propsOf(b).onClick!({}); // not inside flushSync: Ask draws on its own
    flushSync(() => {});
  };
  return { text: () => box.textContent, markup: () => markupOf(box), find, press, draw, buttons, nodes };
}
const settle = async () => { await Bun.sleep(10); flushSync(() => {}); };
const done = (over: Partial<NeedAsk> = {}): NeedAsk => ({ id: 1, key: "question:1", managerId: "m1", text: "Why?", at: 5, state: "answered", answer: "Because.\nSecond line.", why: null, ...over });
const failed = (over: Partial<NeedAsk> = {}) => done({ state: "failed", answer: null, why: "The turn was interrupted.", ...over });

describe("Ask in the row", () => {
  test("the button says its word, and names the item to a screen reader", () => {
    const b = mount(item("question")).find("Ask")!;
    expect(b.textContent).toBe("Ask");
    expect(b.attributes?.get("aria-label")).toBe("Ask about: May I start?");
  });

  test("opens nothing in the row, sends nothing, and points the item's chat at it", async () => {
    const row = mount(item("question"));
    const before = row.markup();
    row.press("Ask");
    await settle();
    expect(row.markup()).toBe(before);
    expect(row.nodes().filter((n) => ["FORM", "INPUT", "TEXTAREA"].includes(n.nodeName))).toEqual([]);
    expect(asked).toEqual([]);
    expect(getFocusPick()).toMatchObject({ ref: "need:question:1", role: "waiting item", label: "May I start?", chat: "m1", need: { title: "May I start?", detail: "It costs money." } });
    expect(location.hash).toBe("#/workspace?root=%2Fp%2Fshop&chat=m1");
  });

  test("an item with a task number names the task", () => {
    mount(item("question", { taskId: 42 })).press("Ask");
    expect(getFocusPick()).toMatchObject({ ref: "task:T-42", role: "waiting item" });
  });

  test("a second item takes the place of the first", () => {
    mount(item("question")).press("Ask");
    mount(item("question", { key: "question:2", title: "Which colour?", managerId: "m2" })).press("Ask");
    expect(getFocusPick()).toMatchObject({ ref: "need:question:2", label: "Which colour?", chat: "m2" });
  });

  test("the drawer it stands in is closed before the chat takes over", () => {
    const seen: unknown[] = [];
    mount(item("question"), { onLeave: () => seen.push(getFocusPick(), location.hash) }).press("Ask");
    expect(seen).toEqual([null, ""]);
    expect(getFocusPick()?.chat).toBe("m1");
  });

  test("Central opens at its own address", () => {
    mount(item("question", { managerId: "c" }), { chats: [chat("c", "parrot", "/p", 1, { central: true })] }).press("Ask");
    expect(getFocusPick()?.chat).toBe("c");
    expect(location.hash).toBe("#/central?chat=c");
  });

  test("an item of no chat goes to the open chat, else the newest; no chat at all, no button", () => {
    const lone = item("friend", { managerId: null });
    for (const [open, to] of [["m3", "m3"], [undefined, "m2"]] as const) {
      location.hash = "";
      mount(lone, { open }).press("Ask");
      expect(getFocusPick()?.chat).toBe(to);
      expect(location.hash).toEndWith(`&chat=${to}`);
    }
    location.hash = "#/workspace?root=%2Fp%2Fshop&chat=m3"; // a part of the page that is not told the open chat reads the address
    mount(lone).press("Ask");
    expect(getFocusPick()?.chat).toBe("m3");
    expect(mount(lone, { chats: [] }).find("Ask")).toBeUndefined();
  });

  test("read-only: what was asked stays readable, nothing to press to ask", () => {
    const row = mount(item("question", { asks: [failed({ why: "Stopped." })] }), { readOnly: true });
    expect(row.text()).toContain("Stopped.");
    expect(row.buttons()).toEqual([]);
  });
});

describe("what was asked about it", () => {
  test("Central is called just that", () => {
    const row = mount(item("question", { managerId: "c", asks: [done({ managerId: "c", state: "sent", answer: null })] }), { chats: [chat("c", "parrot", "/p", 1, { central: true })] });
    expect(row.text()).toContain("Central answers after its current step");
    expect(row.text()).not.toContain("parrot work");
  });

  test("a markdown answer shows as text, not as its marks", () => {
    const row = mount(item("question", { asks: [done({ answer: "## What changed\n- **Click the device name** to rename it" })] }));
    expect(row.text()).toContain("What changedClick the device name to rename it");
    expect(row.text()).not.toMatch(/\*\*|##/);
  });

  test("a known failure is told in his language; an unknown one keeps the server's words", () => {
    const told = (why: string) => mount(item("question", { asks: [failed({ why })] })).text();
    const said = [
      ["Claude could not answer this (it cost $0.02). Try again.", "No answer came. Try again.", "Belum ada jawaban. Coba lagi."],
      ["the manager wrote no answer", "No answer came. Try again.", "Belum ada jawaban. Coba lagi."],
      ["Another side question is being answered. Try again in a moment.", "Another side question is being answered.", "Pertanyaan sampingan lain sedang dijawab."],
      ["that chat reached its spending limit and takes no new message", "The spending limit is reached", "Batas belanja sudah tercapai"],
      ["This chat has no messages to answer from yet.", "This chat has no messages", "Chat ini belum punya pesan"],
      ["claude-manager host is not running (x.sock): ENOENT", "Claude is not running.", "Claude tidak berjalan."],
      ["Something odd.", "Something odd.", "Something odd."],
    ] as const;
    for (const [why, en, id] of said) {
      setCurrentLang("en");
      expect(told(why)).toContain(en);
      setCurrentLang("id");
      expect(told(why)).toContain(id);
    }
  });

  test("the host being down is known by its status, whatever the sentence", async () => {
    reply = () => Response.json({ error: "claude-manager pipe is not ours", action: "start-host" }, { status: 503 });
    const row = mount(item("question", { asks: [failed()] }));
    row.press("Try again");
    await settle();
    expect(row.text()).toContain("Claude is not running.");
  });

  test("the answer stands in the row with the chat's link; he can ask again", async () => {
    const row = mount(item("question", { asks: [done()] }));
    expect(row.text()).toContain("Why? · Parrot · parrot workBecause. Second line.");
    expect(row.nodes().find((n) => n.nodeName === "A")!.attributes!.get("href")).toBe("#/workspace?root=%2Fp%2Fshop&chat=m1");
    expect(row.find("Ask")).toBeDefined();
    row.draw(item("question", { asks: [done({ answer: "long ".repeat(100) })] }));
    row.press("Show all");
    await settle();
    expect(row.find("Show less")).toBeDefined();
  });

  test("failed: the plain reason, and Try again sends the same words to the same chat, one at a time", async () => {
    const row = mount(item("question", { asks: [failed()] }));
    expect(row.text()).toContain("The turn was interrupted.");
    row.press("Try again");
    expect(row.text()).toContain("Parrot · parrot work answers after its current step");
    expect(row.find("Try again")).toBeUndefined();
    await settle();
    expect(asked).toEqual([{ path: "/api/needs/ask", body: { key: "question:1", text: "Why?" } }]);
    asked = [];
    mount(item("question", { key: "question:3", asks: [failed({ managerId: "m2" })] })).press("Try again");
    await settle();
    expect(asked).toEqual([{ path: "/api/needs/ask", body: { key: "question:3", text: "Why?", to: "m2" } }]);
  });

  test("a refused send is told in the row, and Try again takes its place", async () => {
    reply = () => Response.json({ error: "no chat can take it" }, { status: 409 });
    const row = mount(item("question", { asks: [failed()] }));
    row.press("Try again");
    await settle();
    expect(row.text()).toContain("no chat can take it");
    reply = () => Response.json({ ask: done() });
    row.press("Try again");
    await settle();
    expect(row.text()).not.toContain("no chat can take it");
    expect(asked).toHaveLength(2);
  });

  test("a chat that stands still for the item is asked beside it, with the item before his words", async () => {
    for (const kind of ["approval", "crash", "budget"] as const) {
      asked = [];
      forgetAsks();
      reply = () => Response.json({ answer: "It waits for money.", costUsd: 0.01 });
      const row = mount(item(kind, { asks: [failed({ text: "What do you advise?" })] }));
      row.press("Try again");
      expect(row.text()).toContain("Reading the chat…");
      await settle();
      expect(asked).toEqual([{ path: "/api/managers/m1/aside", body: { question: "About this item that waits for me: “May I start?”. It costs money.\n\nWhat do you advise?" } }]);
      expect(row.text()).toContain("It waits for money.Read from the chat; the manager waits for your answer");
    }
  });

  test("a failed side question of a chat that stands still for something else is asked on the side again", async () => {
    setCurrentLang("id");
    reply = () => Response.json({ error: "Something odd." }, { status: 500 });
    const it = item("question");
    const row = mount(it);
    await askNeed({ item: it, to: "m1", text: "Why?", title: "May I start?", still: true });
    await settle();
    expect(row.text()).toContain("Something odd.");
    reply = () => Response.json({ answer: "It waits for money.", costUsd: 0 });
    row.press("Coba lagi");
    await settle();
    expect(asked.map((a) => a.path)).toEqual(["/api/managers/m1/aside", "/api/managers/m1/aside"]);
    expect(row.text()).toContain("It waits for money.");
  });

  test("an older host without the route: the side question instead", async () => {
    reply = (p) => (p.endsWith("/aside") ? Response.json({ answer: "Fine.", costUsd: 0 }) : Response.json({ error: 'unknown verb "needs.ask"' }, { status: 400 }));
    const row = mount(item("question", { asks: [failed()] }));
    row.press("Try again");
    await settle();
    expect(asked.map((a) => a.path)).toEqual(["/api/needs/ask", "/api/managers/m1/aside"]);
    expect(row.text()).toContain("Fine.Read from the chat; the manager does not see this");
  });

  test("Indonesian", () => {
    setCurrentLang("id");
    const row = mount(item("question", { asks: [done({ state: "sent", answer: null })] }));
    expect(row.text()).toContain("Parrot · parrot work menjawab setelah langkahnya selesai");
    expect(row.find("Tanya")!.attributes?.get("aria-label")).toBe("Tanya tentang: May I start?");
  });
});

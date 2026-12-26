// T-1192: asking a manager about an item that waits, in its row. The real row is mounted against a made-up server.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedAsk, NeedItem, NeedKind } from "../src/needs/needs.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import type { NeedsActions } from "../src/web/components/needs.act.tsx";
import { NeedRowView } from "../src/web/components/needs.row.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { forgetAsks } from "../src/web/lib/needs.ask.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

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
  forgetAsks();
  resetSession();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = String(url);
    if (path.includes("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
    asked.push({ path, body: JSON.parse(String(init?.body)) });
    return reply(path);
  }) as unknown as typeof fetch;
});
afterEach(() => { flushSync(() => { for (const r of roots.splice(0)) r.unmount(); }); reply = () => Response.json({}); setCurrentLang("en"); });
afterAll(async () => { await Bun.sleep(20); globalThis.fetch = realFetch; resetSession(); restore(); });

function mount(it: NeedItem, over: { chats?: ManagerRow[]; open?: string; readOnly?: boolean } = {}) {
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
    flushSync(() => propsOf(b).onClick!({}));
  };
  const input = () => nodes().find((n) => n.nodeName === "INPUT")!;
  const type = (value: string) => flushSync(() => propsOf(input()).onChange!({ target: { value } }));
  const send = () => flushSync(() => propsOf(nodes().find((n) => n.nodeName === "FORM")!).onSubmit!({ preventDefault() {} }));
  const listed = () => nodes().find((n) => n.nodeName === "UL" && /Other chats|Chat lain/.test(n.attributes?.get("aria-label") ?? ""))?.childNodes.map((c) => c.textContent);
  return { text: () => box.textContent, find, press, type, send, listed, draw, value: () => propsOf(input()) as unknown as { value: string }, buttons, nodes };
}
const settle = async () => { await Bun.sleep(10); flushSync(() => {}); };
const done = (over: Partial<NeedAsk> = {}): NeedAsk => ({ id: 1, key: "question:1", managerId: "m1", text: "Why?", at: 5, state: "answered", answer: "Because.\nSecond line.", why: null, ...over });

describe("asking about an item", () => {
  test("the Ask button says its word, and names the item to a screen reader", () => {
    const b = mount(item("question")).find("Ask")!;
    expect(b.textContent).toBe("Ask");
    expect(b.attributes?.get("aria-label")).toBe("Ask about: May I start?");
  });
  test("a one-click question goes to the item's chat, waits quietly, and is no answer", async () => {
    const row = mount(item("question"));
    row.press("Ask");
    expect(row.text()).toContain("To parrot · parrot work");
    row.press("Explain simply");
    expect(row.text()).toContain("parrot · parrot work answers after its current step");
    expect(propsOf(row.find("What do you advise?")!)).toMatchObject({ disabled: true }); // one at a time
    await settle();
    expect(asked).toEqual([{ path: "/api/needs/ask", body: { key: "question:1", text: "Explain simply" } }]);
  });

  test("his own words; another chat picked by click goes as `to`", async () => {
    const row = mount(item("question"));
    row.press("Ask");
    row.press("To parrot · parrot work");
    expect(row.listed()).toEqual(["heron · heron work", "otter · Fix the feed"]); // its project first, a closed chat not at all
    row.press("otter · Fix the feed");
    expect(row.listed()).toBeUndefined();
    row.type("  what is this for?  ");
    row.send();
    await settle();
    expect(asked).toEqual([{ path: "/api/needs/ask", body: { key: "question:1", text: "what is this for?", to: "m2" } }]);
    expect(row.value().value).toBe("");
  });

  test("`@` lists the chats and picks; a name being typed is never sent", async () => {
    const row = mount(item("question"));
    row.press("Ask");
    row.type("@feed"); // by title
    expect(row.listed()).toEqual(["otter · Fix the feed"]);
    row.type("@ott"); // by call name, which the title does not hold
    expect(row.listed()).toEqual(["otter · Fix the feed"]);
    row.send();
    expect(row.text()).toContain("To otter · Fix the feed");
    expect(row.value().value).toBe("");
    row.type("@nobody");
    row.send();
    await settle();
    expect(asked).toEqual([]);
  });

  test("Central is called just that", () => {
    const row = mount(item("question", { managerId: "c" }), { chats: [chat("c", "parrot", "/p", 1, { central: true })] });
    row.press("Ask");
    expect(row.find("To Central")).toBeDefined();
  });

  test("a markdown answer shows as text, not as its marks", () => {
    const row = mount(item("question", { asks: [done({ answer: "## What changed\n- **Click the device name** to rename it" })] }));
    expect(row.text()).toContain("What changedClick the device name to rename it");
    expect(row.text()).not.toMatch(/\*\*|##/);
  });

  test("a known failure is told in his language; an unknown one keeps the server's words", async () => {
    const failed = (why: string) => mount(item("question", { asks: [done({ state: "failed", answer: null, why })] })).text();
    const said = [
      ["Claude could not answer this (it cost $0.02). Try again.", "No answer came. Try again.", "Belum ada jawaban. Coba lagi."],
      ["the manager wrote no answer", "No answer came. Try again.", "Belum ada jawaban. Coba lagi."],
      ["Another side question is being answered. Try again in a moment.", "Another side question is being answered.", "Pertanyaan sampingan lain sedang dijawab."],
      ["that chat reached its spending limit and takes no new message", "The spending limit is reached", "Batas belanja sudah tercapai"],
      ["This chat has no messages to answer from yet.", "This chat has no messages", "Chat ini belum punya pesan"],
      ["claude-manager host is not running (x.sock): ENOENT", "The app's background part is not running.", "Bagian latar aplikasi sedang tidak berjalan."],
      ["Something odd.", "Something odd.", "Something odd."],
    ] as const;
    for (const [why, en, id] of said) {
      setCurrentLang("en");
      expect(failed(why)).toContain(en);
      setCurrentLang("id");
      expect(failed(why)).toContain(id);
    }
  });

  test("the host being down is known by its status, whatever the sentence", async () => {
    reply = () => Response.json({ error: "claude-manager pipe is not ours", action: "start-host" }, { status: 503 });
    const row = mount(item("question"));
    row.press("Ask");
    row.press("Explain simply");
    await settle();
    expect(row.text()).toContain("The app's background part is not running.");
  });

  test("the answer stands in the row with the chat's link; he can ask again", () => {
    const row = mount(item("question", { asks: [done()] }));
    expect(row.text()).toContain("Why? · parrot · parrot workBecause. Second line.");
    expect(row.nodes().find((n) => n.nodeName === "A")!.attributes!.get("href")).toBe("#/workspace?root=%2Fp%2Fshop&chat=m1");
    row.press("Ask");
    expect(propsOf(row.find("Explain simply")!)).toMatchObject({ disabled: false });
    row.draw(item("question", { asks: [done({ answer: "long ".repeat(100) })] }));
    row.press("Show all");
    expect(row.find("Show less")).toBeDefined();
  });

  test("failed: the plain reason and Try again sends the same words", async () => {
    const row = mount(item("question", { asks: [done({ state: "failed", answer: null, why: "The turn was interrupted." })] }));
    expect(row.text()).toContain("The turn was interrupted.");
    row.press("Try again");
    await settle();
    expect(asked).toEqual([{ path: "/api/needs/ask", body: { key: "question:1", text: "Why?" } }]);
  });

  test("a refused send is told in the row, and Try again takes its place", async () => {
    reply = () => Response.json({ error: "no chat can take it" }, { status: 409 });
    const row = mount(item("question"));
    row.press("Ask");
    row.press("What if I wait?");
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
      const row = mount(item(kind));
      row.press("Ask");
      row.press("What do you advise?");
      expect(row.text()).toContain("Reading the chat…");
      await settle();
      expect(asked).toEqual([{ path: "/api/managers/m1/aside", body: { question: "About this item that waits for me: “May I start?”. It costs money.\n\nWhat do you advise?" } }]);
      expect(row.text()).toContain("It waits for money.Read from the chat; the manager waits for your answer");
    }
  });

  test("an older host without the route: the side question instead", async () => {
    reply = (p) => (p.endsWith("/aside") ? Response.json({ answer: "Fine.", costUsd: 0 }) : Response.json({ error: 'unknown verb "needs.ask"' }, { status: 400 }));
    const row = mount(item("question"));
    row.press("Ask");
    row.press("Explain simply");
    await settle();
    expect(asked.map((a) => a.path)).toEqual(["/api/needs/ask", "/api/managers/m1/aside"]);
    expect(row.text()).toContain("Fine.Read from the chat; the manager does not see this");
  });

  test("an item of no chat asks the open chat, else the newest; no chat at all, no button", async () => {
    const lone = item("friend", { managerId: null });
    for (const [open, to] of [["m3", "m3"], [undefined, "m2"]] as const) {
      asked = [];
      forgetAsks();
      const row = mount(lone, { open });
      row.press("Ask");
      row.press("Explain simply");
      await settle();
      expect(asked[0]!.body).toMatchObject({ to });
    }
    expect(mount(lone, { chats: [] }).find("Ask")).toBeUndefined();
  });

  test("read-only: what was asked stays readable, nothing to press to ask", () => {
    const row = mount(item("question", { asks: [done({ state: "failed", answer: null, why: "Stopped." })] }), { readOnly: true });
    expect(row.text()).toContain("Stopped.");
    expect(row.buttons()).toEqual([]);
  });

  test("Indonesian", () => {
    setCurrentLang("id");
    const row = mount(item("question", { asks: [done({ state: "sent", answer: null })] }));
    row.press("Tanya");
    for (const said of ["parrot · parrot work menjawab setelah langkahnya selesai", "Ke parrot · parrot work", "Jelaskan dengan sederhana", "Apa saran Anda?", "Kalau saya tunda?", "Kirim pertanyaan"]) expect(row.text()).toContain(said);
  });
});

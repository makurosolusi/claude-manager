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
  ({ id, name, cwd, status: "idle", createdAt: "2026-12-01T00:00:00Z", lastEventAt: `2026-12-20T0${hour}:00:00Z`, ...over }) as unknown as ManagerRow;
const CHATS = [chat("m1", "parrot", "/p/shop", 1), chat("m2", "otter", "/p/blog", 5), chat("m3", "heron", "/p/shop", 2), chat("m4", "gone", "/p/shop", 9, { status: "exited" })];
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
  const find = (label: string) => buttons().find((n) => n.textContent === label);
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
  test("a one-click question goes to the item's chat, waits quietly, and is no answer", async () => {
    const row = mount(item("question"));
    row.press("Ask");
    expect(row.text()).toContain("To parrot");
    row.press("Explain simply");
    expect(row.text()).toContain("parrot answers after its current step");
    expect(propsOf(row.find("What do you advise?")!)).toMatchObject({ disabled: true }); // one at a time
    await settle();
    expect(asked).toEqual([{ path: "/api/needs/ask", body: { key: "question:1", text: "Explain simply" } }]);
  });

  test("his own words; another chat picked by click goes as `to`", async () => {
    const row = mount(item("question"));
    row.press("Ask");
    row.press("To parrot");
    expect(row.listed()).toEqual(["heron", "otter"]); // its project first, a closed chat not at all
    row.press("otter");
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
    row.type("@ott");
    expect(row.listed()).toEqual(["otter"]);
    row.send();
    expect(row.text()).toContain("To otter");
    expect(row.value().value).toBe("");
    row.type("@nobody");
    row.send();
    await settle();
    expect(asked).toEqual([]);
  });

  test("the answer stands in the row with its line breaks and the chat's link; he can ask again", () => {
    const row = mount(item("question", { asks: [done()] }));
    expect(row.text()).toContain("Why? · parrotBecause.\nSecond line.");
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
    for (const said of ["parrot menjawab setelah langkahnya selesai", "Ke parrot", "Jelaskan dengan sederhana", "Apa saran Anda?", "Kalau saya tunda?", "Kirim pertanyaan"]) expect(row.text()).toContain(said);
  });
});

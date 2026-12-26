import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedsView } from "../src/needs/needs.types.ts";
import { AddressCard } from "../src/web/components/workspace.address.card.tsx";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { refreshNeeds, subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

const values: Record<string, unknown> = {};
const puts: unknown[] = [];
const store = new Map<string, string>();
const view = () => ({ etag: "e", local: true, settings: ["ownerAddress", "ownerName"].map((key) => ({ key, value: values[key] ?? null })) });
const fake = async (url: unknown, init?: RequestInit) => {
  if (String(url).includes("/api/needs")) return Response.json({ at: 1, count: 0, items: [], later: 0, partial: [], closed: [] });
  if (init?.method === "PUT") {
    const body = JSON.parse(String(init.body)) as { key: string; value?: unknown };
    puts.push(body);
    values[body.key] = body.value ?? null;
  }
  return Response.json(view());
};

describe("the address card", () => {
  const realFetch = globalThis.fetch;
  const realStore = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let restore = () => {};
  let box: HTMLElement;
  let root: Root;
  beforeAll(() => {
    restore = installTinyDom();
    globalThis.fetch = fake as unknown as typeof fetch;
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
  });
  afterAll(async () => {
    await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
    globalThis.fetch = realFetch;
    if (realStore) Object.defineProperty(globalThis, "localStorage", realStore); else delete (globalThis as { localStorage?: unknown }).localStorage;
    restore();
  });
  beforeEach(() => { for (const k of Object.keys(values)) delete values[k]; puts.length = 0; store.clear(); setCurrentLang("id"); box = tinyBox(); root = createRoot(box); });
  afterEach(() => { flushSync(() => root.unmount()); setCurrentLang("en"); });
  const draw = async (answers = 1, waiting = false) => { flushSync(() => root.render(createElement(AddressCard, { answers, chat: "m1", waiting }))); await Bun.sleep(5); };
  const text = () => markupOf(box);

  test("never on an empty chat, never once a title or the name is known", async () => {
    await draw(0);
    expect(text()).toBe("");
    values.ownerAddress = "Bu";
    await draw(1);
    expect(text()).toBe("");
    delete values.ownerAddress;
    values.ownerName = "Sari";
    await draw(2);
    expect(text()).toBe("");
  });

  test("stays away while a question of this chat waits, and comes back by itself", async () => {
    let items: { key: string; keys: string[]; kind: string; managerId: string }[] = [];
    // Before the card mounts: the first subscriber says how the list is read.
    const stop = subscribeNeeds({ you: {}, on: () => () => {} } as unknown as ManagersSocket, () => {}, {
      fetch: async () => ({ at: 1, count: 0, later: 0, partial: [], closed: [], items }) as unknown as NeedsView,
      doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
    });
    const read = async () => { await refreshNeeds(); await Bun.sleep(5); flushSync(() => {}); };
    try {
      await draw(1, true);
      expect(text()).toBe("");
      items = [{ key: "question:7", keys: ["question:7"], kind: "question", managerId: "m1" }];
      await read();
      await draw(1);
      expect(text()).toBe("");
      // A task parked on him is no question in the chat, and another chat's question is not this one's.
      items = [{ key: "task:3", keys: ["task:3"], kind: "question", managerId: "m1" }, { key: "question:8", keys: ["question:8"], kind: "question", managerId: "m2" }];
      await read();
      expect(text()).toContain("Anda ingin dipanggil apa?");
    } finally {
      stop();
    }
  });

  test("a question does not take it away while he types in it, nor the thanks line", async () => {
    await draw();
    type Node = { childNodes: Node[]; nodeName: string };
    const find = (n: Node): Node | undefined => (n.nodeName === "INPUT" ? n : n.childNodes.map(find).find(Boolean));
    const props = Object.entries(find(box as unknown as Node)!).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { onFocus: () => void };
    flushSync(() => props.onFocus());
    await draw(1, true);
    expect(text()).toContain("Anda ingin dipanggil apa?");
    press(box, "Bu");
    await Bun.sleep(5);
    expect(text()).toContain("Tersimpan: Bu.");
  });

  test("one click saves; Undo takes it back and asks again", async () => {
    await draw();
    for (const part of ["Anda ingin dipanggil apa?", ">Pak<", ">Mbak<", ">Cukup Anda<", "Nama panggilan Anda"]) expect(text()).toContain(part);
    press(box, "Mbak");
    await Bun.sleep(5);
    expect(puts).toEqual([{ key: "ownerAddress", value: "Mbak" }]);
    expect(text()).toContain("Tersimpan: Mbak.");
    press(box, "Batalkan");
    await Bun.sleep(5);
    expect(puts.at(-1)).toEqual({ key: "ownerAddress", reset: true });
    expect(text()).toContain("Anda ingin dipanggil apa?");
  });

  test("a name typed first is saved with the chosen title", async () => {
    await draw();
    type Node = { childNodes: Node[]; nodeName: string };
    const find = (n: Node): Node | undefined => (n.nodeName === "INPUT" ? n : n.childNodes.map(find).find(Boolean));
    const input = find(box as unknown as Node)!;
    const props = Object.entries(input).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { onChange: (e: object) => void };
    flushSync(() => props.onChange({ target: { value: " Sari " } }));
    press(box, "Bu");
    await Bun.sleep(5);
    expect(puts).toEqual([{ key: "ownerName", value: "Sari" }, { key: "ownerAddress", value: "Bu" }]);
    expect(text()).toContain("Tersimpan: Bu Sari.");
  });

  test("English has no gendered titles; close saves nothing and it stays away", async () => {
    setCurrentLang("en");
    await draw();
    expect(text()).toContain("What should your managers call you?");
    expect(text()).not.toMatch(/>(Pak|Bu|Mbak)</);
    const close = (n: { childNodes: unknown[] }): (() => void) | undefined => {
      const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { onClick?: () => void; "aria-label"?: string } | undefined;
      return props?.["aria-label"] === "Just 'you'" && props.onClick ? props.onClick : (n.childNodes as typeof n[]).map(close).find(Boolean);
    };
    flushSync(() => close(box as unknown as { childNodes: unknown[] })!());
    expect(text()).toBe("");
    expect(puts).toEqual([]);
    flushSync(() => root.unmount());
    root = createRoot(box);
    await draw();
    expect(text()).toBe("");
  });
});

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { useSessionActions } from "../src/web/components/manager.session.actions.tsx";
import { SentText } from "../src/web/components/pointing.chip.tsx";
import { parseLocate, useChatLocate } from "../src/web/lib/chat.locate.ts";
import { askMessage, CHAT_QUOTE_INTRO } from "../src/web/lib/selection.actions.ts";
import { replyBlock } from "../src/tasks/reply.line.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// The jump to a quoted message as the page runs it: the pager, the note and way back, and the history it leaves.

const names = ["fetch", "history", "location", "addEventListener", "removeEventListener", "dispatchEvent", "NodeFilter"] as const;
const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
let restore = (): void => undefined;

/** The history of one tab: `entries` grows only on a push. */
let entries: string[] = [];
const hashListeners = new Set<() => void>();
const at = {
  get hash() { return entries.at(-1)!; },
  set hash(v: string) { if (v !== entries.at(-1)) { entries.push(v); hashListeners.forEach((f) => f()); } },
};

/** Transcript pages as the server answers them. */
let answer: () => Response;
let fetches = 0;
/** Rows of the chat on the page. */
let rows: unknown[] = [];

beforeAll(() => {
  restore = installTinyDom();
  put("location", at);
  put("history", { state: null, replaceState: (_s: unknown, _t: string, url: string) => { entries[entries.length - 1] = url; } });
  put("addEventListener", (name: string, f: () => void) => { if (name === "hashchange") hashListeners.add(f); });
  put("removeEventListener", (name: string, f: () => void) => { if (name === "hashchange") hashListeners.delete(f); });
  put("dispatchEvent", (e: Event) => { if (e.type === "hashchange") hashListeners.forEach((f) => f()); return true; });
  put("NodeFilter", { SHOW_TEXT: 4 });
  put("fetch", async () => { fetches++; await Bun.sleep(20); return answer(); });
  Object.assign(document, {
    querySelectorAll: () => rows,
    getElementById: (id: string) => (rows as { id: string }[]).find((r) => r.id === id) ?? null,
    createTreeWalker: () => ({ nextNode: () => null }),
  });
});
let root: Root | null = null;
beforeEach(() => { entries = ["#/workspace?chat=c"]; fetches = 0; rows = []; answer = () => Response.json({ items: [], before: null }); });
afterEach(() => { flushSync(() => root?.unmount()); root = null; hashListeners.clear(); });
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  Object.assign(document, { querySelectorAll: () => [], getElementById: () => null });
  restore();
  for (const [name, d] of real) {
    if (d) Object.defineProperty(globalThis, name, d);
    else delete (globalThis as unknown as Record<string, unknown>)[name];
  }
});

function mount<T>(use: () => T): () => T {
  let got: T;
  const Probe = () => { got = use(); return null; };
  root = createRoot(tinyBox());
  flushSync(() => root!.render(createElement(Probe)));
  return () => got;
}
const until = async (done: () => boolean) => { for (let i = 0; i < 100 && !done(); i++) await Bun.sleep(10); };

describe("loading earlier pages", () => {
  test("a second ask while a page is coming waits for that page", async () => {
    const actions = mount(() => useSessionActions("m1"));
    expect(await Promise.all([actions().loadEarlier(), actions().loadEarlier()])).toEqual([true, true]);
    expect(fetches).toBe(1);
    expect(await actions().loadEarlier()).toBe(false);
  });

  test("a failed fetch is told apart from the start of the chat, and may be asked again", async () => {
    const actions = mount(() => useSessionActions("m1"));
    answer = () => new Response("boom", { status: 500 });
    expect(await actions().loadEarlier()).toBe("failed");
    answer = () => new Response("none", { status: 404 });
    expect(await actions().loadEarlier()).toBe(false);
  });
});

/** A row 100 px high at the top of a scroll box. */
function row(id: string) {
  const box = { scrollTop: 0, getBoundingClientRect: () => ({ top: 0 }) };
  return {
    id: `msg-${id}`, tabIndex: 0, focused: 0, getAttribute: () => null, getBoundingClientRect: () => ({ top: 0, bottom: 100 }), closest: () => box,
    classList: { add() {}, remove() {} }, scrollIntoView() {}, focus() { this.focused++; },
  };
}
const msg = (id: string) => ({ kind: "msg" as const, id, words: "" });

describe("the note and the way back", () => {
  test("says the message is gone only when the chat has no more of it", async () => {
    const chat = mount(() => useChatLocate(async () => false, true));
    chat().locate(msg("gone"));
    await until(() => chat().note !== null);
    expect(chat().note).toContain("not in this chat's history");
    flushSync(() => chat().clearNote());
    expect(chat().note).toBeNull();
  });

  test("a jump with nothing to show only says why, loading no page", () => {
    let loads = 0;
    const chat = mount(() => useChatLocate(async () => ++loads > 0, true));
    flushSync(() => chat().locate(parseLocate("none:missing")!));
    expect(chat().note).toContain("Could not find where this was talked about");
    flushSync(() => chat().locate(parseLocate("none:failed")!));
    expect(chat().note).toContain("Press it again to retry");
    expect(loads).toBe(0);
  });

  test("says it could not load when a page fetch failed", async () => {
    const chat = mount(() => useChatLocate(async () => "failed", true));
    chat().locate(msg("u1"));
    await until(() => chat().note !== null);
    expect(chat().note).toContain("Could not load");
  });

  test("a press while the first jump still loads wins, and nothing says gone", async () => {
    // As the pager does: one page at a time, shared by all who ask while it is on its way.
    let loads = 0;
    let coming: Promise<boolean> | null = null;
    const load = () => coming ??= Bun.sleep(20).then(() => { coming = null; if (++loads === 1) rows = [row("u1"), row("u2")]; return loads < 2; });
    const chat = mount(() => useChatLocate(load, true));
    chat().locate(msg("never"));
    chat().locate(msg("u2"));
    await until(() => chat().back !== null);
    await Bun.sleep(100);
    expect(chat().note).toBeNull();
    expect((rows as { focused: number }[]).map((r) => r.focused)).toEqual([0, 1]);
  });

  test("a jump offers Back, which returns and drops the offer", async () => {
    rows = [row("u1")];
    const chat = mount(() => useChatLocate(async () => false, true));
    expect(chat().back).toBeNull();
    chat().locate(msg("u1"));
    await until(() => chat().back !== null);
    flushSync(() => chat().back!());
    expect(chat().back).toBeNull();
    // The way back waits for frames and ends on the focus: the page must outlive it.
    const [first] = rows as { focused: number }[];
    await until(() => first!.focused === 2);
    expect(first!.focused).toBe(2);
  });
});

describe("pressing a quote", () => {
  const sent = [
    `${replyBlock({ id: "u1", mine: true, at: null, text: "run it" })}ship it`,
    askMessage("the build is green", "why?", CHAT_QUOTE_INTRO),
  ];
  test.each([["a reply", sent[0]!, "msg"], ["a quoted part", sent[1]!, "quote"]])("on %s asks for the jump without a history entry", (_name, text, kind) => {
    let asked: string | null = null;
    hashListeners.add(() => { asked = new URLSearchParams(at.hash.split("?")[1]).get("locate"); });
    const box = tinyBox();
    root = createRoot(box);
    flushSync(() => root!.render(<SentText text={text}>{(t) => <b>{t}</b>}</SentText>));
    const quote = (function find(n: any): any { const p = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as any; return p?.onClick ? p : n.childNodes.map(find).find(Boolean); })(box);
    flushSync(() => quote.onClick({ currentTarget: { closest: () => ({ id: "msg-u9" }) } }));
    expect(entries).toHaveLength(1);
    expect(parseLocate(asked)?.kind).toBe(kind as never);
  });
});

// T-2106: the side answer about an item that waits says what it is about and lets him ask on. The real box, side question and panel
// are mounted together, as at the foot of a chat.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedItem, NeedsView } from "../src/needs/needs.types.ts";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { SideQuestion } from "../src/web/components/workspace.side.question.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { getFocusPick, pickNeed, setFocusPick } from "../src/web/lib/companion.focus.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { forgetAsks } from "../src/web/lib/needs.ask.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { useSideQuestion } from "../src/web/lib/side.question.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const ITEM: NeedItem = { key: "approval:1", keys: ["approval:1"], kind: "approval", at: 1, managerId: "m1", taskId: null, title: "May I delete /Users/someone/secret/plan.txt?", detail: "It cannot be undone.", tone: "warning", canSnooze: false };
const TITLE = "May I delete …/plan.txt?";

interface Node { childNodes: Node[]; nodeName: string; textContent: string }
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const propsOf = (n: Node) => (Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] ?? {}) as Record<string, unknown>;
const attach = { items: [], notice: null, failed: false, uploading: false, rootId: undefined, add: async () => {}, remove() {}, clear() {} };
const socket = { you: "loopback#1", on: () => () => {} } as unknown as ManagersSocket;
const still = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} } as const;

/** Every POST: its path and the question sent. */
let posts: { path: string; question: string }[] = [];
let reply: () => Response;
const realFetch = globalThis.fetch;
const roots: Root[] = [];
let stops: (() => void)[] = [];
const keys = new Set<(e: object) => void>();
let restore = () => {};

beforeAll(() => {
  restore = installTinyDom();
  Object.assign(window, {
    addEventListener: (kind: string, fn: (e: object) => void) => { if (kind === "keydown") keys.add(fn); },
    removeEventListener: (_kind: string, fn: (e: object) => void) => { keys.delete(fn); },
  });
});
beforeEach(() => {
  posts = [];
  reply = () => Response.json({ answer: "Yes.", costUsd: 0 });
  location.hash = "#/workspace?root=%2Fp%2Fshop&chat=m1";
  setFocusPick(null);
  forgetAsks();
  resetSession();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = String(url);
    if (path.includes("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
    if (init?.method !== "POST") return Response.json({ error: "not found" }, { status: 404 });
    const body = JSON.parse(String(init.body)) as { question: string; do?: string };
    // The head start sent when he starts to type (warmAtOnce) orders and answers nothing, so it is not counted.
    if (path.endsWith("/api/quick") && body.do === "ready") return Response.json({});
    posts.push({ path, question: body.question });
    return reply();
  }) as unknown as typeof fetch;
});
afterEach(() => {
  flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
  for (const s of stops.splice(0)) s();
  setFocusPick(null);
  setCurrentLang("en");
});
afterAll(async () => { await Bun.sleep(20); location.hash = ""; globalThis.fetch = realFetch; resetSession(); closeManagersSocket(); restore(); });

const settle = async () => { await Bun.sleep(10); flushSync(() => {}); };
/** Waits for something to appear, also on a busy machine; after 2 s the expectation that follows says what is missing. */
const until = async (holds: () => boolean) => { for (const end = Date.now() + 2000; !holds() && Date.now() < end;) await settle(); };

/** A chat that stands still for the item, with its message box and side answer. */
async function foot() {
  const view: NeedsView = { at: 1, count: 1, items: [ITEM], later: 0, partial: [], closed: [] };
  stops.push(subscribeNeeds(socket, () => {}, { fetch: async () => view, readOnly: () => false, doc: still, timers: { set: () => 0, clear: () => {} } }));
  await settle();
  const sent: string[] = [];
  let entered = 0;
  function Foot() {
    const side = useSideQuestion("m1");
    return (
      <>
        {side.aside && <SideQuestion aside={side.aside} chat="m1" onWrite={() => void entered++} onClose={side.close} onRetry={side.again} />}
        {createElement(WorkspaceComposer, {
          managerId: "m1", onSend: (text: string) => void sent.push(text), onAside: side.running ? undefined : side.ask,
          working: false, onStop() {}, onNewChat() {}, meta: EMPTY_META, attach: attach as never, placeholder: "Reply",
        })}
      </>
    );
  }
  const el = tinyBox();
  const root = createRoot(el);
  roots.push(root);
  flushSync(() => root.render(<Foot />));
  const nodes = () => all(el as unknown as Node);
  const textarea = () => nodes().map(propsOf).find((p) => p.role === "combobox")! as { onChange: (e: unknown) => void; onKeyDown: (e: unknown) => void };
  const panel = () => nodes().find((n) => n.nodeName === "SECTION" && /^(Side answer|Jawaban samping)$/.test(String(propsOf(n)["aria-label"])));
  const answered = () => until(() => !/Reading the chat…|Membaca chat…/.test(panel()?.textContent ?? ""));
  return {
    sent, panel,
    entered: () => entered,
    type: (words: string) => flushSync(() => textarea().onChange({ target: { value: words } })),
    /** `held`: the test sends the answer later, so there is none to wait for. */
    ask: async (words: string, held = false) => {
      flushSync(() => textarea().onChange({ target: { value: words } }));
      flushSync(() => textarea().onKeyDown({ key: "Enter", preventDefault() {}, stopPropagation() {}, nativeEvent: {} }));
      await settle();
      if (!held) await answered();
    },
    press: async (label: string) => { press(el, label); await settle(); await answered(); },
    /** The panel's "About" line and its hover text. */
    about: () => all(panel()!).filter((n) => n.nodeName === "P" && /^(About|Tentang): /.test(n.textContent)).map((n) => [n.textContent, propsOf(n).title]),
    buttons: () => all(panel()!).filter((n) => n.nodeName === "BUTTON").map((n) => n.textContent).filter(Boolean),
  };
}
const point = () => flushSync(() => pickNeed({ item: ITEM, title: ITEM.title, detail: ITEM.detail }, "m1"));

describe("the side answer about an item that waits", () => {
  test("says what it is about with paths masked, offers to ask on, and leaves the item waiting", async () => {
    const f = await foot();
    point();
    await f.ask("is it safe?");
    expect(f.about()).toEqual([[`About: ${TITLE}`, TITLE]]);
    expect(f.panel()!.textContent).toContain("is it safe?Yes.");
    expect(f.buttons()).toEqual(["Ask more"]);
    expect(posts.map((p) => p.path.split("/").at(-1))).toEqual(["aside"]); // nothing answers the item
    expect(f.sent).toEqual([]);
  });

  test("Ask more, then why?: the topic is back, he is in the box, and the earlier exchange goes along within the limit", async () => {
    const f = await foot();
    point();
    reply = () => Response.json({ answer: "z".repeat(5000), costUsd: 0 });
    await f.ask("is it safe?");
    expect(getFocusPick()).toBeNull();
    await f.press("Ask more");
    expect([getFocusPick()?.need?.item.key, getFocusPick()?.chat, f.entered()]).toEqual(["approval:1", "m1", 1]);
    expect(f.panel()).toBeDefined();
    await f.ask("why?");
    const { question } = posts[1]!;
    expect(question).toContain(ITEM.title);
    expect(question).toContain(`My last question: “is it safe?” Your answer: “${"z".repeat(599)}…”`);
    expect(question).toEndWith("\n\nwhy?");
    expect(question.length).toBeLessThanOrEqual(2000);
    expect(f.sent).toEqual([]);
    expect(f.panel()!.textContent).not.toContain("My last question");
  });

  test("over three questions only the newest exchange goes along", async () => {
    const f = await foot();
    point();
    for (const [i, words] of ["one?", "two?", "three?"].entries()) {
      reply = () => Response.json({ answer: `answer ${i}`, costUsd: 0 });
      await f.ask(words);
      await f.press("Ask more");
    }
    expect(getFocusPick()?.need?.last).toBe("My last question: “three?” Your answer: “answer 2”");
    await f.ask("four?");
    expect(posts.at(-1)!.question).toContain("“three?”");
    expect(posts.at(-1)!.question).not.toContain("“two?”");
  });

  test("a failed run keeps the line, offers Try again only, and the retry keeps the line", async () => {
    const f = await foot();
    point();
    reply = () => Response.json({ error: "boom" }, { status: 502 });
    await f.ask("is it safe?");
    expect(f.about()).toHaveLength(1);
    expect(f.panel()!.textContent).toContain("boom");
    expect(f.buttons()).toEqual(["Try again"]);
    reply = () => Response.json({ answer: "Now yes.", costUsd: 0 });
    await f.press("Try again");
    expect(posts[1]!.question).toBe(posts[0]!.question);
    expect(f.about()).toHaveLength(1);
    expect(f.buttons()).toEqual(["Ask more"]);
  });

  test("in Indonesian too", async () => {
    setCurrentLang("id");
    const f = await foot();
    point();
    await f.ask("amankah?");
    expect(f.about()[0]![0]).toStartWith("Tentang: ");
    await f.press("Tanya lagi");
    expect(getFocusPick()?.need?.last).toBe("Pertanyaan saya sebelumnya: “amankah?” Jawaban Anda: “Yes.”");
  });

  test("comes into view when asked, answered, failed and after Ask more; never on a mere re-render", async () => {
    const proto = Object.getPrototypeOf(tinyBox()) as { scrollIntoView?: (to: object) => void };
    const frame = globalThis.requestAnimationFrame;
    const seen: [string, object][] = [];
    let frames: FrameRequestCallback[] = [];
    proto.scrollIntoView = function (this: Node, to: object) { seen.push([this.textContent, to]); };
    globalThis.requestAnimationFrame = (fn) => frames.push(fn);
    const paint = () => { for (const fn of frames.splice(0)) fn(0); };
    try {
      const f = await foot();
      point();
      let answer = (_: Response) => {};
      reply = () => new Promise<Response>((done) => { answer = done; }) as unknown as Response;
      await f.ask("is it safe?", true);
      expect(seen.map(([text]) => text.includes("Reading the chat…"))).toEqual([true]);
      expect(seen[0]![1]).toEqual({ block: "nearest" });
      answer(Response.json({ answer: "Yes.", costUsd: 0 }));
      await until(() => seen.length >= 2);
      expect(seen).toHaveLength(2);
      expect(seen[1]![0]).toContain("Yes.");
      f.type("a draft"); // draws the foot again
      expect(seen).toHaveLength(2);
      paint();
      seen.length = 0;
      await f.press("Ask more");
      expect([f.entered(), seen.length]).toEqual([1, 0]); // not before the box has grown
      paint();
      expect(seen).toHaveLength(1);
      reply = () => Response.json({ error: "boom" }, { status: 502 });
      await f.ask("why?"); // replaces the shown one, then fails
      await until(() => !!seen.at(-1)?.[0].includes("boom"));
      expect(seen.at(-1)![0]).toContain("boom");
      reply = () => Response.json({ answer: "Fine.", costUsd: 0 });
      await f.press("Try again");
      await f.press("Ask more");
      await f.press("Close side answer");
      const before = seen.length;
      paint(); // closed before its frame
      expect(seen).toHaveLength(before);
    } finally {
      delete proto.scrollIntoView;
      globalThis.requestAnimationFrame = frame;
    }
  });

  test("Esc and the X still close it", async () => {
    const f = await foot();
    point();
    await f.ask("is it safe?");
    flushSync(() => { for (const fn of [...keys]) fn({ key: "Escape", defaultPrevented: false, preventDefault() {}, stopPropagation() {} }); });
    expect(f.panel()).toBeUndefined();
    point();
    await f.ask("again?");
    await f.press("Close side answer");
    expect(f.panel()).toBeUndefined();
  });
});

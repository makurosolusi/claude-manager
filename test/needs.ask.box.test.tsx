// T-2106: asking about an item that waits, in the chat's message box. The real box and the foot's arrival hook are mounted; the row
// that leads here: needs.ask.view.test.tsx.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { NeedItem, NeedKind, NeedsView } from "../src/needs/needs.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { NeedsPeek } from "../src/web/components/needs.peek.tsx";
import { VoiceButton } from "../src/web/components/voice.button.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { getFocusPick, pickNeed, pickTask, setFocusPick, splitPointing, takeFocusLine } from "../src/web/lib/companion.focus.ts";
import { resetManagerRows, subscribeManagerRows } from "../src/web/lib/managers.list.store.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { ASK_MAX, forgetAsks } from "../src/web/lib/needs.ask.ts";
import { askAbout, useNeedArrival } from "../src/web/lib/needs.point.ts";
import { refreshNeeds, subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import type { Spoken } from "../src/web/lib/workspace.client.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const chat = (id: string, name: string, over: object = {}) =>
  ({ id, name: `${name} work`, callName: name, cwd: "/p/shop", status: "idle", createdAt: "2026-12-01T00:00:00Z", lastEventAt: "2026-12-20T01:00:00Z", ...over }) as unknown as ManagerRow;
const A = chat("m1", "parrot"), B = chat("m2", "otter"), CENTRAL = chat("c", "lion", { central: true });
const item = (kind: NeedKind, over: Partial<NeedItem> = {}): NeedItem =>
  ({ key: `${kind}:1`, keys: [`${kind}:1`], kind, at: 1, managerId: "m1", taskId: null, title: "May I start?", detail: "It costs money.", tone: "warning", canSnooze: false, ...over });
const topic = (it: NeedItem) => ({ item: it, title: it.title, detail: it.detail });
const NEED_QUICK = ["Explain simply", "What do you advise?", "What if I wait?"];

interface Node { childNodes: Node[]; nodeName: string; textContent: string }
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const propsOf = (n: Node) => (Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] ?? {}) as Record<string, unknown>;
const attach = { items: [], notice: null, failed: false, uploading: false, rootId: undefined, add: async () => {}, remove() {}, clear() {} };
const socket = { you: "loopback#1", on: () => () => {} } as unknown as ManagersSocket;
const still = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} } as const;

let asked: { path: string; body: unknown }[] = [];
let write = true;
const realFetch = globalThis.fetch;
const roots: Root[] = [];
let stops: (() => void)[] = [];
/** The page's `hashchange` listeners: the tiny page has no events of its own. */
const hashHeard = new Set<() => void>();
let restore = () => {};

beforeAll(() => {
  restore = installTinyDom();
  Object.assign(globalThis, {
    addEventListener: (kind: string, fn: () => void) => { if (kind === "hashchange") hashHeard.add(fn); },
    removeEventListener: (_kind: string, fn: () => void) => { hashHeard.delete(fn); },
  });
});
beforeEach(() => {
  asked = [];
  write = true;
  location.hash = "#/workspace?root=%2Fp%2Fshop&chat=m1";
  setFocusPick(null);
  forgetAsks();
  resetSession();
  resetManagerRows();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = String(url);
    if (path.includes("/api/session")) return Response.json({ write, token: "t" }); // test-only token
    if (init?.method !== "POST") return Response.json({ error: "not found" }, { status: 404 });
    asked.push({ path, body: JSON.parse(String(init.body)) });
    return Response.json(path.endsWith("/aside") ? { answer: "Yes.", costUsd: 0 } : {});
  }) as unknown as typeof fetch;
});
afterEach(() => {
  flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
  for (const s of stops.splice(0)) s();
  setFocusPick(null);
  setCurrentLang("en");
});
afterAll(async () => { await Bun.sleep(20); location.hash = ""; globalThis.fetch = realFetch; resetSession(); resetManagerRows(); closeManagersSocket(); restore(); });

const settle = async () => { await Bun.sleep(10); flushSync(() => {}); };
/** The page knows these chats. */
async function knows(...chats: ManagerRow[]) {
  stops.push(subscribeManagerRows(socket, () => {}, { fetchRows: async () => chats, doc: still, timers: { set: () => 0, clear: () => {} } } as never));
  await settle();
}
/** The page's list of what waits, read before anything is drawn; the returned function reads it anew (an error: that read fails). */
async function lists(first: NeedItem[] | Error, over: Partial<NeedsView> = {}) {
  let now = first;
  const read = async (): Promise<NeedsView> => {
    if (now instanceof Error) throw now;
    return { at: 1, count: now.length, items: now, later: 0, partial: [], closed: [], ...over };
  };
  stops.push(subscribeNeeds(socket, () => {}, { fetch: read, readOnly: () => false, doc: still, timers: { set: () => 0, clear: () => {} } }));
  await settle();
  return async (next: NeedItem[] | Error) => { now = next; await refreshNeeds(); flushSync(() => {}); };
}
function draw(el: React.ReactNode) {
  const box = tinyBox();
  const root = createRoot(box);
  roots.push(root);
  flushSync(() => root.render(el));
  return box;
}

interface Fiber { type: unknown; memoizedProps: unknown; child: Fiber | null; sibling: Fiber | null; stateNode: { current: Fiber } }
/** The voice button's props in the tree on screen: the tiny page has no microphone to speak a turn with. */
function voiceOf(container: object): Parameters<typeof VoiceButton>[0] {
  const top = Object.entries(container).find(([k]) => k.startsWith("__reactContainer$"))![1] as Fiber;
  const find = (f: Fiber | null): Fiber | null => (!f || f.type === VoiceButton ? f : find(f.child) ?? find(f.sibling));
  return find(top.stateNode.current)!.memoizedProps as Parameters<typeof VoiceButton>[0];
}

type Over = { attach?: object; aside?: boolean; blockedReason?: string; working?: boolean; allowQuestion?: boolean };
/** A chat's message box; `sent` holds what became an ordinary message (with its pointing line), `beside` what was asked on the side. */
function box(id: string, { aside = true, attach: files, ...over }: Over = {}) {
  const sent: unknown[][] = [];
  const beside: unknown[][] = [];
  const dictated: Spoken[] = [];
  const onSend = (text: string, images: unknown[], question?: boolean, spoken: Spoken = false) => { dictated.push(spoken); sent.push([text, images.length, !!question, takeFocusLine(text, !!spoken, undefined, id)]); };
  const el = draw(createElement(WorkspaceComposer, {
    managerId: id, onSend, working: false, onStop() {}, onNewChat() {}, meta: EMPTY_META, attach: { ...attach, ...files } as never, placeholder: "Reply",
    ...(aside ? { onAside: (q: string, shown?: string) => { beside.push([q, shown]); } } : {}), ...over,
  }));
  const nodes = () => all(el as unknown as Node);
  const textarea = () => nodes().map(propsOf).find((p) => p.role === "combobox")! as { value: string; onChange: (e: unknown) => void; onKeyDown: (e: unknown) => void };
  return {
    sent, beside, dictated,
    /** One turn of a conversation: what the box lends its voice button as it is drawn now. */
    speak: (words: string, spoken?: Spoken) => flushSync(() => { void voiceOf(el).send(words, spoken); }),
    text: () => el.textContent!, markup: () => markupOf(el), nodes,
    draft: () => textarea().value,
    type: (value: string) => flushSync(() => textarea().onChange({ target: { value } })),
    enter: () => flushSync(() => textarea().onKeyDown({ key: "Enter", preventDefault() {}, stopPropagation() {}, nativeEvent: {} })),
    press: (label: string) => { press(el, label); flushSync(() => {}); },
    /** What the Ask / Do it switch stands on; it is drawn twice (narrow and wide box). */
    stands: () => [...new Set(nodes().map(propsOf).filter((p) => p.type === "radio" && p.checked).map((p) => p.value))].join(),
    choose: (value: "ask" | "do") => flushSync(() => (nodes().map(propsOf).find((p) => p.type === "radio" && p.value === value)!.onChange as () => void)()),
    drop: () => flushSync(() => (nodes().map(propsOf).find((p) => p["aria-label"] === "Remove what you point at")!.onClick as () => void)()),
    chips: () => nodes().filter((n) => n.nodeName === "P" && /^(About|Tentang):/.test(n.textContent)).map((n) => n.textContent),
    quick: () => { const g = nodes().find((n) => /^(Quick questions|Pertanyaan cepat)$/.test(String(propsOf(n)["aria-label"]))); return g ? g.childNodes.map((n) => n.textContent) : []; },
  };
}
const point = (it: NeedItem, id = "m1") => flushSync(() => pickNeed(topic(it), id));

describe("the topic at the message box", () => {
  test("one chip with the three quick questions, only at its own chat; the draft stays", () => {
    const a = box("m1"), b = box("m2");
    a.type("my draft");
    point(item("question", { managerId: "m2" }), "m2");
    expect([a.chips(), a.quick(), a.draft()]).toEqual([[], [], "my draft"]);
    expect([b.chips(), b.quick()]).toEqual([["About: May I start?"], NEED_QUICK]);
  });

  test("a quick question goes at once with the pointing line, as a question, once; the draft stays and the chip goes", () => {
    const a = box("m1");
    a.type("my draft");
    point(item("question"));
    a.press("What do you advise?");
    expect(a.sent).toEqual([["What do you advise?", 0, true, 'Owner is pointing at: waiting item "May I start?" on /workspace (ref need:question:1)']]);
    expect(a.beside).toEqual([]);
    expect([a.chips(), a.draft()]).toEqual([[], "my draft"]);
  });

  test("his own words go as an ordinary message that names the task", () => {
    const a = box("m1");
    point(item("question", { taskId: 42 }));
    a.type("what is this for?");
    a.enter();
    expect(a.sent).toEqual([["what is this for?", 0, false, 'Owner is pointing at: waiting item "May I start?" on /workspace (ref task:T-42)']]);
  });

  test("an item that was answered meanwhile can still be asked about", async () => {
    const now = await lists([item("question")]);
    const a = box("m1");
    point(item("question"));
    await now([]);
    expect(a.chips()).toHaveLength(1);
    a.press("Explain simply");
    expect(a.sent).toHaveLength(1);
  });

  test("another chat's message leaves the topic where it is", () => {
    point(item("question"), "m2");
    expect(takeFocusLine("hello", false, undefined, "m1")).toBeUndefined();
    expect(getFocusPick()?.chat).toBe("m2");
    expect(takeFocusLine("hello", false, undefined, "m2")).toContain("ref need:question:1");
  });

  test("asked twice, then another item: one chip, the newest item", () => {
    const a = box("m1");
    point(item("question"));
    point(item("question"));
    expect(a.chips()).toEqual(["About: May I start?"]);
    point(item("question", { key: "question:2", title: "Which colour?" }));
    expect(a.chips()).toEqual(["About: Which colour?"]);
  });

  test("a long title is whole in the line, on hover and in the words that are sent; two lines on a phone, one from there up", () => {
    // made up, test-only
    const title = "Apakah halaman pendaftaran pelanggan perlu dibuat ulang dari awal supaya tombol lanjut tidak tertutup keyboard di ponsel lama, atau cukup diperbaiki jaraknya saja?" + " ya".repeat(25);
    const a = box("m1");
    point(item("question", { title }));
    const line = propsOf(a.nodes().find((n) => n.nodeName === "P" && n.textContent === `About: ${title}`)!);
    expect(line.title).toBe(title);
    expect(String(line.className).split(" ")).toEqual(expect.arrayContaining(["line-clamp-2", "sm:line-clamp-1"]));
    a.press("Explain simply");
    expect(a.sent[0]![3]).toContain(`waiting item "${title}" on`);
  });

  test("a task's title is cut as it was", () => {
    const a = box("m1");
    flushSync(() => pickTask(7, "Fix the footer ".repeat(10)));
    expect(a.chips()[0]).toEndWith("…");
  });

  test("a thing on the screen keeps one line", () => {
    const a = box("m1");
    flushSync(() => setFocusPick({ ref: "button:Save", role: "button", label: "Save", route: "/workspace", from: "alt" }));
    expect(String(propsOf(a.nodes().find((n) => n.nodeName === "P" && n.textContent === "Pointing at: Save")!).className)).toContain("truncate");
  });

  test("a very long title with quotes, a key and a path: masked", () => {
    const key = ["sk", "ant", "api03", "x".repeat(40)].join("-"); // made up, test-only
    const a = box("m1");
    point(item("question", { title: `Use "${key}"\nfrom /Users/me/secret/footer.ts ${"and more ".repeat(35)}` }));
    const [chip] = a.chips();
    expect(chip).toEndWith("and more and more");
    expect(a.markup()).not.toContain(key);
    expect(a.markup()).not.toContain("/Users/me");
    expect(String(propsOf(a.nodes().find((n) => n.nodeName === "P" && n.textContent === chip)!).className)).toContain("line-clamp-2");
    a.press("Explain simply");
    const said = `Explain simply\n\n[${a.sent[0]![3]}]`;
    expect(said).not.toContain(key);
    expect(splitPointing(said).pointing).toMatchObject({ role: "waiting item" }); // the quotes in the title do not break the line
  });

  test("the quick questions of a task are the ones they were, and it takes no other chat", async () => {
    await knows(A, B);
    const a = box("m1");
    flushSync(() => pickTask(7, "Fix the footer"));
    expect(a.quick()).toEqual(["Where does it stand?", "What is still missing?", "What do you need from me?"]);
    expect(a.text()).not.toContain("Another chat");
  });

  test("Indonesian", async () => {
    await knows(A, B);
    setCurrentLang("id");
    const a = box("m1");
    point(item("question"));
    expect(a.chips()).toEqual(["Tentang: May I start?"]);
    expect(a.quick()).toEqual(["Jelaskan dengan sederhana", "Apa saran Anda?", "Kalau saya tunda?"]);
    expect(a.text()).toContain("Chat lain");
  });
});

describe("a chat that stands still for the item", () => {
  const before = "About this item that waits for me: “May I start?”. It costs money.\n\n";

  test("a quick question and his own words are asked on the side, never sent as a message, also from a stopped chat", () => {
    for (const kind of ["approval", "crash", "budget"] as const) {
      const a = box("m1", { blockedReason: "stopped", working: true });
      point(item(kind));
      expect(a.quick()).toEqual(NEED_QUICK);
      a.press("What do you advise?");
      point(item(kind));
      a.type("  why now?  ");
      a.enter();
      expect(a.beside).toEqual([[`${before}What do you advise?`, "What do you advise?"], [`${before}why now?`, "why now?"]]);
      expect(a.sent).toEqual([]);
      expect([a.chips(), a.draft()]).toEqual([[], ""]);
      expect(getFocusPick()).toBeNull();
    }
  });

  test("without a side question in the box, the item's row takes it", async () => {
    const a = box("m1", { aside: false });
    point(item("approval"));
    a.press("Explain simply");
    await settle();
    expect(asked).toEqual([{ path: "/api/managers/m1/aside", body: { question: `${before}Explain simply` } }]);
    expect(a.sent).toEqual([]);
  });

  test("words longer than a question may be stay in the box, with the reason", () => {
    const a = box("m1");
    point(item("approval"));
    a.type("x".repeat(ASK_MAX + 5));
    a.enter();
    expect([a.beside, a.sent]).toEqual([[], []]);
    expect(a.draft()).toHaveLength(ASK_MAX + 5);
  });

  test("the same item at another chat is an ordinary message there", () => {
    const b = box("m2");
    point(item("approval"), "m2");
    b.press("Explain simply");
    expect([b.sent.length, b.beside]).toEqual([1, []]);
  });

  test("a stopped chat still blocks a question about an ordinary item", () => {
    const a = box("m1", { blockedReason: "stopped" });
    point(item("question"));
    expect([a.chips(), a.quick()]).toEqual([["About: May I start?"], []]);
  });

  const line = 'Owner is pointing at: waiting item "May I start?" on /workspace (ref need:approval:1)';

  test("settled while it stands at the box: his words, also long ones, and a quick question are ordinary messages with the topic", async () => {
    const now = await lists([item("approval")]);
    const a = box("m1");
    const long = "x".repeat(ASK_MAX + 5);
    point(item("approval"));
    a.type(long);
    a.enter();
    expect([a.sent, a.beside]).toEqual([[], []]); // it still waits: too long for the side
    await now([item("approval", { key: "approval:2", keys: ["approval:2"], managerId: "m2" })]); // another chat's waits, not this one
    a.enter();
    point(item("approval"));
    a.press("Explain simply");
    expect(a.sent).toEqual([[long, 0, false, line], ["Explain simply", 0, true, line]]);
    expect(a.beside).toEqual([]);
  });

  test("on the side while it waits, also folded with others or put off", async () => {
    for (const [items, over] of [
      [[item("approval")], {}],
      [[item("approval", { key: "approval:9", keys: ["approval:9", "approval:1"] })], {}],
      [[], { later: 1, laterItems: [{ keys: ["approval:1"], title: "May I start?", until: 2 }] }],
      [[], { later: 1 }], // a host that does not name what was put off
      [[], { partial: ["approval"] }], // this source could not be read
    ] as [NeedItem[], Partial<NeedsView>][]) {
      await lists(items, over);
      const a = box("m1");
      point(item("approval"));
      a.type("why now?");
      a.enter();
      expect([a.beside.length, a.sent.length]).toEqual([1, 0]);
      flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
      for (const s of stops.splice(0)) s();
    }
  });

  test("a list that was never read, or whose last read failed, takes nothing back", async () => {
    const now = await lists(new Error("down"));
    const a = box("m1");
    const ask = () => { point(item("approval")); a.type("why now?"); a.enter(); };
    ask();
    await now([]);
    await now(new Error("down"));
    ask();
    expect([a.beside.length, a.sent.length]).toEqual([2, 0]);
  });
});

describe("a question about an item of a chat that stands still for another one", () => {
  const before = "About this item that waits for me: “May I start?”. It costs money.\n\n";
  const PICTURE = { key: "p1", id: "p1", name: "shot.png", size: 3, image: true, status: "done" }; // made up, test-only
  const open = (over: Over = {}) => { const a = box("m1", { allowQuestion: true, ...over }); point(item("question")); return a; };
  const types = (a: ReturnType<typeof open>, text = "why now?") => { a.type(text); a.enter(); };
  const waits = [item("question"), item("approval")];

  test("a quick question goes on the side whatever the switch says, also from a stopped chat", async () => {
    await lists(waits);
    for (const over of [{}, { blockedReason: "stopped" }]) {
      const a = open(over);
      a.press("What do you advise?");
      point(item("question"));
      a.choose("do");
      a.press("Explain simply");
      expect([a.beside.map((b) => b[0]), a.sent]).toEqual([[`${before}What do you advise?`, `${before}Explain simply`], []]);
    }
  });

  test("typed and spoken words go on the side on Ask, and stay an ordinary message with their files on Do it", async () => {
    await lists(waits);
    const a = open({ attach: { items: [PICTURE] } });
    types(a);
    point(item("question"));
    a.speak("and now?");
    expect([a.beside.map((b) => b[1]), a.sent]).toEqual([["why now?", "and now?"], []]);
    for (const say of [() => types(a, "build it"), () => a.speak("build it")]) {
      point(item("question"));
      a.choose("do");
      say();
    }
    expect(a.sent.map((s) => s.slice(0, 3))).toEqual([["build it", 1, false], ["build it", 0, false]]);
    expect(a.beside).toHaveLength(2);
  });

  test("files stay, and the box says so only on Ask", async () => {
    await lists(waits);
    const a = open({ attach: { items: [PICTURE] } });
    expect(a.text()).toContain("Your files stay here");
    a.choose("do");
    expect(a.text()).not.toContain("Your files stay here");
  });

  test("an ordinary message when nothing makes this chat stand still, or the list could not be read", async () => {
    for (const items of [
      [item("question")],
      [item("question"), item("approval", { managerId: "m2" })],
      [item("question"), item("approval", { key: "policy:1", keys: ["policy:1"] })], // a policy request stops no turn
      new Error("down"),
    ]) {
      await lists(items);
      const a = open();
      types(a);
      point(item("question"));
      a.press("Explain simply");
      expect([a.beside, a.sent.map((s) => s[2])]).toEqual([[], [true, true]]);
      flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
      for (const s of stops.splice(0)) s();
    }
  });

  test("the approval is settled while the question stands at the box: an ordinary message from then on", async () => {
    const now = await lists(waits);
    const a = open();
    await now([item("question")]);
    types(a);
    expect([a.beside, a.sent.length]).toEqual([[], 1]);
  });

  test("a pause that is put off, or folded with other chats', still stops this one", async () => {
    const keys = ["budget:m2:1", "budget:m1:1"];
    for (const [items, over] of [
      [[item("question")], { later: 1, laterItems: [{ keys, title: "Paused by budget", until: 2 }] }],
      [[item("question"), item("budget", { key: keys[0]!, keys, managerId: null })], {}],
    ] as [NeedItem[], Partial<NeedsView>][]) {
      await lists(items, over);
      const a = open();
      types(a);
      expect([a.beside.length, a.sent]).toEqual([1, []]);
      flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
      for (const s of stops.splice(0)) s();
    }
  });

  test("while another side question runs, the item's row takes it, still on the side", async () => {
    await lists(waits);
    const a = open({ aside: false });
    a.press("Explain simply");
    await settle();
    expect(asked).toEqual([{ path: "/api/managers/m1/aside", body: { question: `${before}Explain simply` } }]);
    expect(a.sent).toEqual([]);
  });
});

describe("files at a question that goes on the side", () => {
  const STAY = "Your files stay here: this question goes as words only.";
  const picture = { key: "p1", id: "p1", name: "shot.png", size: 3, image: true, status: "done" }; // made up, test-only

  test("the box says they stay, and the question still goes; not without files, nor for an ordinary message", () => {
    let cleared = 0;
    const a = box("m1", { attach: { items: [picture], clear: () => { cleared++; } } });
    expect(a.text()).not.toContain(STAY);
    point(item("question"));
    expect(a.text()).not.toContain(STAY);
    point(item("approval"));
    expect(a.nodes().filter((n) => propsOf(n).role === "status" && n.textContent === STAY)).toHaveLength(1);
    expect(a.nodes().filter((n) => propsOf(n).role === "alert" && n.textContent.includes(STAY))).toEqual([]); // nothing went wrong
    a.type("why now?");
    a.enter();
    expect([a.beside.length, a.sent, cleared]).toEqual([1, [], 0]);
    expect(a.text()).not.toContain(STAY);
    const b = box("m1");
    point(item("approval"));
    expect(b.text()).not.toContain(STAY);
  });

  test("what keeps the box from sending is said first", () => {
    const a = box("m1", { attach: { items: [{ ...picture, status: "uploading" }], uploading: true } });
    const b = box("m1", { attach: { items: [{ ...picture, status: "error" }], failed: true } });
    point(item("approval"));
    expect(a.text()).toContain("A file is still uploading.");
    expect(b.text()).toContain("A file did not upload.");
    expect(a.text() + b.text()).not.toContain(STAY);
  });

  test("Indonesian", () => {
    setCurrentLang("id");
    const a = box("m1", { attach: { items: [picture] } });
    point(item("approval"));
    expect(a.text()).toContain("Lampiran tetap di sini: pertanyaan ini hanya membawa kata-kata.");
  });
});

describe("picture marks at a question that goes on the side", () => {
  const picture = { key: "p1", id: "p1", name: "shot.png", size: 3, image: true, status: "done" }; // made up, test-only
  const open = (over: Over = {}) => { const a = box("m1", { allowQuestion: true, attach: { items: [picture] }, ...over }); point(item("approval")); return a; };
  const send = (a: ReturnType<typeof open>) => propsOf(a.nodes().find((n) => propsOf(n)["aria-label"] === "Send message")!);
  const field = (a: ReturnType<typeof open>) => { const p = propsOf(a.nodes().find((n) => propsOf(n).role === "combobox")!); return [p.placeholder, p["aria-label"]]; };

  test("marks alone are nothing to ask: Send is off and Enter asks nothing", () => {
    const a = open();
    a.type("[Image 1]");
    expect(send(a).disabled).toBe(true);
    a.enter();
    a.speak("[Image 1]");
    expect([a.beside, a.sent, a.draft()]).toEqual([[], [], "[Image 1]"]);
  });

  test("only the words are asked and shown; the box empties and the picture stays", () => {
    let cleared = 0;
    const a = open({ attach: { items: [picture], clear: () => { cleared++; } } });
    a.type("[Image 1] How long would that take?");
    a.enter();
    expect(a.beside.map((b) => b[1])).toEqual(["How long would that take?"]);
    expect(String(a.beside[0]![0])).not.toContain("[Image");
    expect([a.draft(), cleared, a.sent]).toEqual(["", 0, []]);
    point(item("approval"));
    a.type("[Gambar 1] a [Gambar 2] b");
    a.enter();
    point(item("approval"));
    a.speak("[Image 1] and now?");
    expect(a.beside.map((b) => b[1]).slice(1)).toEqual(["a b", "and now?"]);
  });

  test("marks do not count towards how long a question may be", () => {
    const a = open();
    a.type(`[Image 1] ${"x".repeat(ASK_MAX)}`);
    a.enter();
    expect(a.beside).toHaveLength(1);
  });

  test("the box says it takes a question only while the chat stands still for it", async () => {
    await lists([item("question"), item("approval")]);
    const a = box("m1", { allowQuestion: true });
    expect(field(a)).toEqual(["Reply", "Reply"]);
    point(item("question"));
    expect(field(a)).toEqual(["Ask about this…", "Ask about this…"]);
    a.choose("do");
    expect(field(a)).toEqual(["Reply", "Reply"]);
    setCurrentLang("id");
    a.choose("ask");
    expect(field(a)).toEqual(["Tanya tentang ini…", "Tanya tentang ini…"]);
  });

  test("Do it sends an ordinary message with its mark and its picture", async () => {
    await lists([item("question"), item("approval")]);
    const a = box("m1", { allowQuestion: true, attach: { items: [picture] } });
    point(item("question"));
    a.choose("do");
    a.type("[Image 1] fix this");
    a.enter();
    expect([a.beside, a.sent.map((s) => s.slice(0, 3))]).toEqual([[], [["[Image 1] fix this", 1, false]]]);
  });
});

describe("the Ask / Do it switch", () => {
  const open = () => box("m1", { allowQuestion: true });
  const says = (a: ReturnType<typeof open>, text: string) => { a.type(text); a.enter(); return a.sent.at(-1)!.slice(0, 3); };

  test("an item puts it on Ask and leaves his words; after sending, a message without a topic starts on Do it", () => {
    const a = open();
    expect(a.stands()).toBe("do");
    a.type("what is this for?");
    point(item("question"));
    expect([a.stands(), a.draft()]).toEqual(["ask", "what is this for?"]);
    a.enter();
    expect(a.sent).toEqual([["what is this for?", 0, true, expect.stringContaining("ref need:question:1")]]);
    expect(a.stands()).toBe("do");
    expect(says(a, "build it")).toEqual(["build it", 0, false]);
  });

  test("set to Do it by hand it stays so while he types and is sent so; the next item puts it on Ask again", () => {
    const a = open();
    point(item("question"));
    a.choose("do");
    a.type("then");
    expect(a.stands()).toBe("do");
    expect(says(a, "then build it")).toEqual(["then build it", 0, false]);
    point(item("question"));
    a.choose("do");
    point(item("question", { key: "question:2" }));
    expect(a.stands()).toBe("ask");
  });

  test("the topic taken away: back on Do it, his words stay", () => {
    const a = open();
    a.type("my draft");
    point(item("question"));
    a.drop();
    expect([a.chips(), a.stands(), a.draft()]).toEqual([[], "do", "my draft"]);
  });

  test("spoken words about an item are a question, use the topic up and leave the draft", () => {
    const a = open();
    a.type("my draft");
    point(item("question"));
    a.speak("what is this for?");
    expect(a.sent).toEqual([["what is this for?", 0, true, expect.stringContaining("ref need:question:1")]]);
    expect(a.dictated).toEqual([true]);
    expect([a.chips(), a.stands(), a.draft()]).toEqual([[], "do", "my draft"]);
  });

  test("each turn of a conversation goes as the switch stands then", () => {
    const a = open();
    a.speak("one");
    a.choose("ask");
    a.speak("two");
    expect(a.stands()).toBe("do");
    a.speak("three");
    point(item("question"));
    a.choose("do");
    a.speak("four");
    expect(a.sent.map((s) => [s[0], s[2]])).toEqual([["one", false], ["two", true], ["three", false], ["four", false]]);
    expect(a.dictated).toEqual([true, true, true, true]);
  });

  test("a box without the switch sends spoken words as work", () => {
    const a = box("m1");
    point(item("question"));
    a.speak("then build it");
    expect(a.sent[0]!.slice(0, 3)).toEqual(["then build it", 0, false]);
  });

  test("words after the call are an ordinary message, also with Ask chosen or an item at the box that waits; what he points at goes with them", () => {
    const a = open();
    a.choose("ask");
    a.speak("buka laporan", "called");
    expect(a.stands()).toBe("ask");
    point(item("approval"));
    a.speak("cek CI", "called");
    expect(a.sent.map((s) => s.slice(0, 3))).toEqual([["buka laporan", 0, false], ["cek CI", 0, false]]);
    expect([a.dictated, a.beside]).toEqual([["called", "called"], []]);
    expect(a.sent[1]![3]).toContain("ref need:approval:1");
  });

  test("spoken words go on the side while the chat stands still for the item", () => {
    const a = open();
    point(item("approval"));
    a.speak("why now?");
    expect([a.beside.map((b) => b[1]), a.sent, a.stands()]).toEqual([["why now?"], [], "do"]);
  });

  test("what he chose for the item stands when he comes back to its chat; only his own press counts", () => {
    const leave = () => flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
    open();
    point(item("question"));
    leave(); // never pressed
    box("m2", { allowQuestion: true });
    leave();
    const back = open();
    expect(back.stands()).toBe("ask");
    back.choose("do");
    leave();
    box("m2", { allowQuestion: true });
    leave();
    const again = open();
    expect(again.stands()).toBe("do");
    point(item("question", { key: "question:2" }));
    expect(again.stands()).toBe("ask");
  });

  test("the switch going back after a send is not his choice: the same item again stands on Ask, also in a box drawn anew", () => {
    const a = open();
    point(item("question"));
    says(a, "what is this for?");
    expect(a.stands()).toBe("do");
    point(item("question"));
    expect([a.stands(), open().stands()]).toEqual(["ask", "ask"]);
  });

  test("a box that opens with the item already there stands on Ask", () => {
    point(item("question"));
    expect(open().stands()).toBe("ask");
  });

  test("another chat's item, a task and a thing on the screen do not move it, either way", () => {
    const a = open();
    const others = [
      () => pickNeed(topic(item("question", { managerId: "m2" })), "m2"),
      () => pickTask(7, "Fix the footer"),
      () => setFocusPick({ ref: "button:Save", role: "button", label: "Save", route: "/workspace", from: "alt" }),
    ];
    for (const set of ["do", "ask"] as const) {
      a.choose(set);
      for (const other of others) {
        flushSync(other);
        expect(a.stands()).toBe(set);
      }
    }
  });
});

describe("the way to the box", () => {
  const Foot = ({ id, enter }: { id: string; enter: () => void }) => { useNeedArrival(id, enter); return null; };
  const go = async () => { for (const f of [...hashHeard]) f(); await settle(); };

  test("the open chat: what lies over it closes, then its box takes him at once; the address stays", () => {
    const seen: string[] = [];
    draw(<Foot id="m1" enter={() => seen.push(`in the box of ${getFocusPick()?.chat}`)} />);
    const at = location.hash;
    askAbout(topic(item("question")), A, () => seen.push("closed"));
    expect(seen).toEqual(["closed", "in the box of m1"]);
    expect(location.hash).toBe(at);
  });

  test("another chat: it opens, and its box takes him once it is there, once; the open one's does not", async () => {
    const seen: string[] = [];
    draw(<Foot id="m1" enter={() => seen.push("m1")} />);
    askAbout(topic(item("question", { managerId: "m2" })), B);
    expect(location.hash).toBe("#/workspace?root=%2Fp%2Fshop&chat=m2");
    await go();
    expect(seen).toEqual([]);
    draw(<Foot id="m2" enter={() => seen.push("m2")} />);
    await settle();
    await go();
    expect(seen).toEqual(["m2"]);
  });

  test("from a page without a chat, Central too", async () => {
    location.hash = "#/managers/needs-you";
    const seen: string[] = [];
    askAbout(topic(item("question", { managerId: "c" })), CENTRAL);
    expect(location.hash).toBe("#/central?chat=c");
    draw(<Foot id="c" enter={() => seen.push("c")} />);
    await settle();
    expect(seen).toEqual(["c"]);
  });

  test("Another chat takes the item along; the list has no chat that ended, and is not there without another", async () => {
    await knows(A, B, chat("m9", "gone", { status: "exited" }));
    const a = box("m1"), b = box("m2");
    a.type("my draft");
    point(item("question"));
    const menu = a.nodes().find((n) => propsOf(n).role === "menu")!;
    expect(menu.childNodes.map((n) => n.textContent)).toEqual(["Otter · otter work"]);
    a.press("Otter · otter work");
    expect(location.hash).toEndWith("chat=m2");
    expect([a.chips(), a.draft(), b.chips()]).toEqual([[], "my draft", ["About: May I start?"]]);
  });

  test("the only chat has no Another chat", async () => {
    await knows(A, chat("m9", "gone", { status: "exited" }));
    const a = box("m1");
    point(item("question"));
    expect(a.chips()).toHaveLength(1);
    expect(a.text()).not.toContain("Another chat");
  });

  test("the bell's menu has Ask on every row a chat can be asked about: it closes and leads to that chat", async () => {
    location.hash = "#/tasks";
    await knows(A, B);
    const items = [item("question", { managerId: "m2" }), item("approval")];
    const view: NeedsView = { at: Date.now(), count: 2, items, later: 0, partial: [], closed: [] };
    stops.push(subscribeNeeds(socket, () => {}, { fetch: async () => view, readOnly: () => false, doc: still, timers: { set: () => 0, clear: () => {} } }));
    await settle();
    let left = 0;
    const menu = draw(<NeedsPeek onLeave={() => void left++} />);
    const asks = all(menu as unknown as Node).filter((n) => String(propsOf(n)["aria-label"]).startsWith("Ask about: "));
    expect(asks).toHaveLength(2);
    press(menu, "Ask about: May I start?");
    expect(left).toBe(1);
    expect(getFocusPick()).toMatchObject({ chat: "m2", role: "waiting item" });
    expect(location.hash).toBe("#/workspace?root=%2Fp%2Fshop&chat=m2");
  });
});

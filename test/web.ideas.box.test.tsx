import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { Idea, IdeaList } from "../src/ideas/ideas.types.ts";
import { ChatOptionsView } from "../src/web/components/workspace.chips.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { replyBlock } from "../src/tasks/reply.line.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { refreshIdeas } from "../src/web/lib/ideas.client.ts";
import { getReply, sendWithReply, setReply } from "../src/web/lib/chat.reply.ts";
import { loadDraft, saveDraft } from "../src/web/lib/chat.draft.ts";
import { IdeasRoot, readLink } from "../src/web/lib/ideas.use.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// The idea list wired into the real message box (T-1393, T-1395): nothing he wrote is overwritten, doubled or misplaced.

const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const names = ["fetch", "localStorage"] as const;
const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const saved = new Map<string, string>();
let restore = (): void => undefined;

interface Call { method: string; path: string; body: Record<string, unknown> }
let calls: Call[] = [];
let list: IdeaList;
let answer: (c: Call) => unknown;
/** Writes wait here while `holding`. */
let holding = false;
let held: (() => void)[] = [];

const idea = (id: string, over: Partial<Idea> = {}): Idea =>
  ({ id, project: "/p", text: `text of ${id}`, pos: 1, rev: 1, createdAt: 0, updatedAt: 0, discussedAt: null, sentUuid: null, deletedAt: null, pictures: [], ...over });

beforeAll(() => {
  restore = installTinyDom();
  // The tiny page has no focus; the box and the list move it.
  Object.assign(Object.getPrototypeOf(tinyBox()), { focus() {}, setSelectionRange() {} });
  put("localStorage", {
    getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k),
    get length() { return saved.size; }, key: (i: number) => [...saved.keys()][i] ?? null,
  });
});
beforeEach(() => {
  saved.clear();
  calls = [];
  held = [];
  holding = false;
  list = { open: [], discussed: [], deleted: [] };
  resetSession();
  answer = (c) => (c.path.endsWith("/take")
    ? { text: "the old idea", rev: 3, images: [] }
    : { idea: idea(String(c.body.id ?? "idea-0001"), { text: String(c.body.text ?? ""), rev: 2 }) });
  put("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ write: true, token: "t" });
    const c: Call = { method: init?.method ?? "GET", path: url, body: init?.body ? JSON.parse(String(init.body)) : {} };
    if (c.method === "GET") return Response.json(url.startsWith("/api/ideas") ? list : { settings: [], divisions: [] });
    calls.push(c);
    if (holding) await new Promise<void>((done) => held.push(done));
    return Response.json(answer(c));
  });
});
let root: Root | null = null;
let box: HTMLElement;
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  setCurrentLang("en");
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  list = { open: [], discussed: [], deleted: [] }; await refreshIdeas(""); // the list is kept per project for the whole run: the next file's box would show it
  restore();
  for (const [name, d] of real) {
    if (d) Object.defineProperty(globalThis, name, d);
    else delete (globalThis as unknown as Record<string, unknown>)[name];
  }
});

const settle = () => Bun.sleep(10);
const release = async () => { holding = false; held.splice(0).forEach((done) => done()); await settle(); };

interface Node { nodeName: string; textContent: string; childNodes: Node[] }
type Props = Record<string, any>;
const propsOf = (n: Node): Props => (Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] ?? {}) as Props;
const all = (n: Node = box as unknown as Node): Node[] => [n, ...n.childNodes.flatMap((c) => all(c))];
const find = (what: (p: Props, n: Node) => boolean): Node => {
  const hit = all().find((n) => what(propsOf(n), n));
  if (!hit) throw new Error("not on screen");
  return hit;
};
const button = (name: string) => find((p, n) => n.nodeName === "BUTTON" && (p["aria-label"] === name || n.textContent === name));
const press = async (name: string) => { flushSync(() => propsOf(button(name)).onClick({ currentTarget: { closest: () => null } })); await settle(); };
const area = () => find((p) => p.id === "workspace-composer");
/** The closed strip of a list whose top idea is `idea-one1`: it says that idea's title. */
const CLOSED = "Ideas: Text of idea-one1";
const value = (): string => propsOf(area()).value;
const type = async (text: string) => { flushSync(() => propsOf(area()).onChange({ target: { value: text } })); await settle(); };
const ctrlS = async () => {
  flushSync(() => propsOf(area()).onKeyDown({ key: "s", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, nativeEvent: {}, preventDefault() {} }));
  await settle();
};

let n = 0;
/** A message box with its own draft; `draw` again changes its props. */
async function open(over: Props = {}, ideasRoot?: string) {
  const key = over.draftKey ?? `chat:${++n}`;
  const attach = { items: [], notice: null, add: async () => {}, remove() {}, clear() {}, restore: () => 0, uploading: false, failed: false, rootId: "/p", ...over.attach };
  const draw = async (more: Props = {}) => {
    const composer = createElement(WorkspaceComposer, { onSend: () => {}, working: false, onStop() {}, onNewChat() {}, meta: EMPTY_META, placeholder: "Reply", ...over, ...more, draftKey: key, attach } as never);
    box ??= tinyBox();
    root ??= createRoot(box);
    flushSync(() => root!.render(ideasRoot === undefined ? composer : createElement(IdeasRoot.Provider, { value: ideasRoot }, composer)));
    await settle();
  };
  box = tinyBox();
  await draw();
  return { key, draw };
}
const close = async () => { flushSync(() => root!.unmount()); root = null; await settle(); };
const writes = () => calls.map((c) => `${c.method} ${c.path.replace("/api/ideas", "")}`);

/** Counts the uploads and answers each: one left open would keep the page's single upload place from the next test. */
const answeringXhr = (sent: () => void) => class {
  upload = {}; status = 201; responseText = '{"id":"x"}'; onload = () => {};
  open() {}
  setRequestHeader() {}
  send() { sent(); queueMicrotask(() => this.onload()); }
};

describe("the box hook-up", () => {
  test("a picture pasted on an idea's edit form goes to that form, not into the message box", async () => {
    list = { open: [idea("idea-one1", { project: "" })], discussed: [], deleted: [] };
    let uploads = 0;
    put("XMLHttpRequest", answeringXhr(() => uploads++));
    const boxAdds: unknown[] = [];
    await open({ attach: { add: (files: unknown) => { boxAdds.push(files); return []; } } });
    await type("untouched");
    await press(CLOSED);
    await press("Edit");
    const form = find((p) => p["data-own-drop"] === "");
    const field = all(form).find((n) => n.nodeName === "TEXTAREA")!;
    Object.assign(field, { value: "text of idea-one1", selectionStart: 0, selectionEnd: 0, focus() {}, setSelectionRange() {} });
    // Every paste handler from the edit's text field outwards, as the browser's bubbling would reach them.
    const path = (n: Node): Node[] | null => (n === field ? [n] : n.childNodes.reduce<Node[] | null>((hit, c) => hit ?? path(c)?.concat(n) ?? null, null));
    const event = { target: field, clipboardData: { files: [new File(["x"], "shot.png", { type: "image/png" })], getData: () => "" }, preventDefault() {} };
    for (const n of path(box as unknown as Node)!) flushSync(() => propsOf(n).onPaste?.({ ...event, currentTarget: n }));
    await settle();
    expect(uploads).toBe(1);
    expect(boxAdds).toEqual([]);
    expect(value()).toBe("untouched");
    delete (globalThis as unknown as Record<string, unknown>).XMLHttpRequest;
  });

  test("Esc closes the list only from inside it: not from a viewer (a portal), not after the menu took it", async () => {
    list = { open: [idea("idea-one1", { project: "" })], discussed: [], deleted: [] };
    await open();
    await press(CLOSED);
    const card = find((p) => !!p.onKeyDown && String(p.className).includes("rounded-xl"));
    const inside = find((p) => p.type === "search");
    const esc = (target: unknown, defaultPrevented = false) => {
      flushSync(() => propsOf(card).onKeyDown({ target, currentTarget: card, stopPropagation() {}, nativeEvent: { key: "Escape", defaultPrevented, preventDefault() {} } }));
    };
    const isOpen = () => all().some((n) => propsOf(n).type === "search");
    esc(tinyBox());
    expect(isOpen()).toBe(true);
    esc(inside, true);
    expect(isOpen()).toBe(true);
    esc(inside);
    expect(isOpen()).toBe(false);
  });

  test("a file dropped on the edit form goes to it alone; dropped elsewhere it goes to the message box", async () => {
    list = { open: [idea("idea-one1", { project: "" })], discussed: [], deleted: [] };
    let uploads = 0;
    put("XMLHttpRequest", answeringXhr(() => uploads++));
    const drops: ((e: unknown) => void)[] = [];
    const win = window as unknown as { addEventListener: (type: string, fn: (e: unknown) => void) => void };
    const listen = win.addEventListener;
    win.addEventListener = (type, fn) => { if (type === "drop") drops.push(fn); };
    const doc = document as unknown as { elementsFromPoint?: () => object[] };
    try {
      const boxAdds: unknown[] = [];
      await open({ attach: { add: (files: unknown) => { boxAdds.push(files); return []; } } });
      await press(CLOSED);
      await press("Edit");
      const form = find((p) => p["data-own-drop"] === "");
      const field = all(form).find((n) => n.nodeName === "TEXTAREA")!;
      Object.assign(field, { value: "text of idea-one1", selectionStart: 0, selectionEnd: 0, focus() {}, setSelectionRange() {}, closest: () => form });
      const drop = async (over: object) => {
        doc.elementsFromPoint = () => [over];
        const event = { clientX: 1, clientY: 1, dataTransfer: { types: ["Files"], files: [new File(["x"], "shot.png", { type: "image/png" })] }, preventDefault() {} };
        for (const fn of drops) flushSync(() => fn(event));
        await settle();
      };
      await drop(field);
      expect([uploads, boxAdds.length]).toEqual([1, 0]);
      await drop({ closest: () => null });
      expect([uploads, boxAdds.length]).toEqual([1, 1]);
    } finally {
      win.addEventListener = listen;
      delete doc.elementsFromPoint;
      delete (globalThis as unknown as Record<string, unknown>).XMLHttpRequest;
    }
  });

  test("Ctrl+S saves the text and empties the box", async () => {
    await open();
    await type("a thought");
    await ctrlS();
    expect(calls[0]!.body).toMatchObject({ root: "/p", text: "a thought" });
    expect(value()).toBe("");
  });

  test("so does the button", async () => {
    await open();
    await type("a thought");
    await press("Save for later");
    expect(writes()).toEqual(["POST "]);
    expect(value()).toBe("");
  });

  test("sending a loaded idea marks it discussed", async () => {
    saveDraft("chat:loaded", "from the list", []);
    saved.set("cm.idea.chat:loaded", JSON.stringify({ id: "idea-mine", rev: 1, shas: {} }));
    await open({ draftKey: "chat:loaded" });
    await press("Send message");
    expect(calls[0]).toMatchObject({ method: "PATCH", body: { discussed: true } });
    expect(readLink("chat:loaded")).toBeNull();
  });

  test("Central's ideas belong to no project, whatever folder its uploads use", async () => {
    await open({}, "");
    await type("a thought");
    await ctrlS();
    expect(calls[0]!.body.root).toBe("");
    expect(await Bun.file(new URL("../src/web/pages/central.page.tsx", import.meta.url)).text()).toMatch(/<IdeasRoot\.Provider value="">\s*<ActiveChat/);
  });

  test.each([["uploading", "A file is still uploading."], ["failed", "A file did not upload."]])("Ctrl+S says why while a picture is %s", async (flag, why) => {
    await open({ attach: { [flag]: true } });
    await type("a thought");
    await ctrlS();
    expect(box.textContent).toContain(why);
    expect(calls).toEqual([]);
    expect(value()).toBe("a thought");
  });
});

/** `run` in a window 420 px tall. */
const onShortWindow = async (run: () => Promise<void>) => {
  const before = Object.getOwnPropertyDescriptor(window, "innerHeight");
  try {
    Object.defineProperty(window, "innerHeight", { value: 420, configurable: true });
    await run();
  } finally {
    if (before) Object.defineProperty(window, "innerHeight", before);
    else delete (window as unknown as Record<string, unknown>).innerHeight;
  }
};

describe("a short window", () => {
  test("the message box grows less there and scrolls, so Send stays on screen", () => onShortWindow(async () => {
    await open();
    expect(propsOf(area()).className).toContain("max-h-24");
    expect(propsOf(area()).className).not.toContain("max-h-[200px]");
  }));

  test("in a narrow box Ask/Do shares the options line instead of taking a row", () => onShortWindow(async () => {
    await open({ allowQuestion: true, options: createElement("span", null, "OPTIONS") });
    const classes = all().map((node) => String(propsOf(node).className ?? ""));
    expect(classes.filter((c) => c.includes("@[26rem]/box:hidden"))).toHaveLength(1);
    expect(classes.filter((c) => c.includes("@max-[26rem]/box:hidden"))).toHaveLength(1);
    const line = find((p) => String(p.className).includes("@[26rem]/box:hidden"));
    const host = all().find((node) => node.childNodes.includes(line))!;
    expect(host.textContent).toStartWith("OPTIONS");
    const row = all().find((node) => node.childNodes.includes(host))!;
    expect(String(propsOf(row).className).split(" ")).toEqual(expect.arrayContaining(["min-w-0", "items-center"]));
  }));

  test("the open idea list takes less of it",() => onShortWindow(async () => {
    list = { open: [idea("idea-one1", { project: "" })], discussed: [], deleted: [] };
    await open();
    await press(CLOSED);
    expect(find((p) => String(p.className).includes("overflow-y-auto")).nodeName).toBe("DIV");
    expect(all().some((node) => String(propsOf(node).className).includes("max-h-[min(20rem,28dvh)]"))).toBe(true);
  }));
});

const classesOf = (node: Node): string[] => String(propsOf(node).className ?? "").split(" ");
const parentOf = (node: Node): Node => all().find((p) => p.childNodes.includes(node))!;

describe("a window with no room for all of the foot", () => {
  const openIdeas = async () => {
    list = { open: [idea("idea-one1", { project: "" })], discussed: [], deleted: [] };
    await open({ beside: createElement("div", { role: "group" }, "NOTICE") });
    await press(CLOSED);
    return find((p) => String(p.className).includes("overflow-y-auto"));
  };

  test("the idea list is what shrinks, through every box around it; its button and the message box stay whole", () => onShortWindow(async () => {
    const panel = await openIdeas();
    expect(classesOf(panel)).toContain("min-h-11");
    const card = parentOf(panel), strip = parentOf(card), shared = parentOf(strip), wrap = parentOf(shared);
    for (const node of [card, strip, shared, wrap]) expect(classesOf(node)).toContain("min-h-0");
    for (const node of [strip, shared]) expect(classesOf(node)).toContain("shrink-1!");
    expect(classesOf(button("Ideas · 1"))).toContain("shrink-0");
    expect(classesOf(wrap)).toContain("*:shrink-0");
    // A wrapped row cannot shrink its items, so an open list turns the shared row into a column.
    expect(classesOf(shared)).toContain("[&:has(>div>div>[aria-expanded=true])]:flex-col");
    expect(shared.textContent).toContain("NOTICE");
  }));

  test("the chat's foot passes the height down to the box", async () => {
    const foot = await Bun.file(new URL("../src/web/components/workspace.active.foot.tsx", import.meta.url)).text();
    expect(foot).toContain('<div className="flex min-h-0 flex-col pb-[env(safe-area-inset-bottom)]">');
    expect(foot).toContain("flex min-h-0 flex-col gap-2 pt-2 pb-6 *:shrink-0");
    expect(foot).toContain("<div className={FOLD_ROOM}><ComposerFold");
  });
});

describe("the one Options button on a short window", () => {
  const draw = async (value: string) => {
    box = tinyBox();
    root = createRoot(box);
    flushSync(() => root!.render(createElement(ChatOptionsView, {
      one: true, role: { value, cwd: undefined, confirm: false, onPick() {} }, model: { picked: undefined, name: undefined, busy: false, onPick() {} },
      mode: { shown: "auto", isDefault: false, running: null, usual: null, onPick() {} },
    } as never)));
    await settle();
    const own = find((p) => String(p["aria-label"]).startsWith("Options: "));
    const [role, mode] = own.childNodes.filter((c) => c.nodeName === "SPAN");
    return { name: String(propsOf(own)["aria-label"]), role: classesOf(role!), mode: classesOf(mode!) };
  };

  test("plain Claude leaves a narrow line to the mode, and the button's name keeps both", () => onShortWindow(async () => {
    const { name, role, mode } = await draw("claude");
    expect(role).toContain("@max-[22rem]/box:hidden");
    expect(mode).toContain("flex-none");
    expect(name).toStartWith("Options: Plain Claude");
  }));

  test("another role keeps its name and the mode is shortened", () => onShortWindow(async () => {
    const { role, mode } = await draw("division:web");
    expect(role).toContain("@max-[22rem]/box:flex-none");
    expect(role).not.toContain("@max-[22rem]/box:hidden");
    expect(mode).toContain("@max-[22rem]/box:flex-initial");
  }));

  test("a taller window is as before", async () => {
    const { role } = await draw("claude");
    expect(role).not.toContain("@max-[22rem]/box:hidden");
  });
});

describe("Discuss now", () => {
  const listOpen = () => propsOf(find((p, n) => p["aria-expanded"] !== undefined && n.textContent.startsWith("Ideas")))["aria-expanded"];
  const pressIt = async () => {
    list = { open: [idea("idea-one1", { project: "" })], discussed: [], deleted: [] };
    await open();
    await press(CLOSED);
    await press("Discuss now");
    await settle();
  };

  test("closes the list once the idea is in the box", async () => {
    await pressIt();
    expect(value()).toBe("the old idea");
    expect(listOpen()).toBe(false);
    expect(box.textContent).toContain("From your ideas");
  });

  test("leaves the list open when it fails", async () => {
    answer = () => ({ text: null });
    await pressIt();
    expect(box.textContent).toContain("That did not work");
    expect(listOpen()).toBe(true);
  });
});

describe("an answer that comes late", () => {
  const savingThen = async (meanwhile: () => Promise<void>) => {
    const b = await open();
    await type("first");
    holding = true;
    await ctrlS();
    await meanwhile();
    await release();
    return b;
  };

  test("he sent meanwhile: the empty box gets no link", async () => {
    const { key } = await savingThen(() => press("Send message"));
    expect(readLink(key)).toBeNull();
  });

  test("he cleared the box meanwhile: no link", async () => {
    const { key } = await savingThen(() => type(""));
    expect(readLink(key)).toBeNull();
  });

  test("he sent and typed something new: the new text is not linked", async () => {
    const { key } = await savingThen(async () => { await press("Send message"); await type("unrelated"); });
    expect(readLink(key)).toBeNull();
    expect(value()).toBe("unrelated");
  });

  test("he switched chat during Save: draft and link agree, so saving again makes no duplicate", async () => {
    const { key } = await savingThen(close);
    expect(loadDraft(key)?.text).toBe("first");
    expect(readLink(key)?.id).toBe(String(calls[0]!.body.id));
    await open({ draftKey: key });
    await ctrlS();
    expect(writes()[1]).toBe(`PATCH /${calls[0]!.body.id}`);
  });

  test("he switched chat during Discuss now: nothing is linked or replaced", async () => {
    list = { open: [idea("idea-old1", { project: "" })], discussed: [], deleted: [] };
    const { key } = await open();
    await press("Ideas: Text of idea-old1");
    holding = true;
    await press("Discuss now");
    await close();
    await release();
    expect(writes()).toEqual(["POST /idea-old1/take"]);
    expect(readLink(key)).toBeNull();
  });
});

describe("a refused send", () => {
  const refused = async () => {
    saveDraft("chat:refused", "from the list", []);
    saved.set("cm.idea.chat:refused", JSON.stringify({ id: "idea-mine", rev: 1, shas: {} }));
    const b = await open({ draftKey: "chat:refused", onSend: async () => false });
    await press("Send message");
    return b;
  };

  test("gives the link back when the text comes back into the box", async () => {
    const { key, draw } = await refused();
    await draw({ fill: { text: "from the list", n: 1 } });
    expect(readLink(key)).toMatchObject({ id: "idea-mine" });
    await ctrlS();
    expect(writes()).toEqual(["PATCH /idea-mine"]);
  });

  test("gives it back to the kept draft when the page was left", async () => {
    const { key } = await refused();
    await close();
    await open({ draftKey: key });
    expect(value()).toBe("from the list");
    await ctrlS();
    expect(writes()).toEqual(["PATCH /idea-mine"]);
  });

  test("not to something else he typed", async () => {
    const { key } = await refused();
    await type("unrelated");
    expect(readLink(key)).toBeNull();
    await ctrlS();
    expect(writes()).toEqual(["POST "]);
  });
});

describe("with a pending reply", () => {
  const ref = { id: "msg_01Ab", mine: false, at: "2026-12-25T14:03:00", text: "The build is green." };
  let sends: string[] = [];
  /** The box wired to the reply as the chat page wires it. */
  const replying = async (draftKey = "chat:reply") => {
    sends = [];
    setReply("c1", ref);
    await open({ draftKey, onSend: (t: string) => sendWithReply("c1", t, async (sent) => { sends.push(sent); return true; }, () => "") });
  };

  test("a sent message carries it, and it is no longer pending", async () => {
    await replying();
    await type("ship it");
    await press("Send message");
    expect(sends).toEqual([`${replyBlock(ref)}ship it`]);
    expect(getReply("c1")).toBeNull();
  });

  test("an idea sent with it is still marked discussed", async () => {
    saveDraft("chat:idea-reply", "from the list", []);
    saved.set("cm.idea.chat:idea-reply", JSON.stringify({ id: "idea-mine", rev: 1, shas: {} }));
    await replying("chat:idea-reply");
    await press("Send message");
    expect(sends).toEqual([`${replyBlock(ref)}from the list`]);
    expect(calls[0]).toMatchObject({ method: "PATCH", path: "/api/ideas/idea-mine", body: { discussed: true } });
    expect(readLink("chat:idea-reply")).toBeNull();
  });

  test("Save for later sends nothing and keeps it", async () => {
    await replying();
    await type("a thought");
    await press("Save for later");
    expect(writes()).toEqual(["POST "]);
    expect(sends).toEqual([]);
    expect(getReply("c1")).toEqual(ref);
  });
});

describe("the list", () => {
  const openList = async () => {
    list = { open: [idea("idea-one1", { project: "" })], discussed: [], deleted: [] };
    await open();
    await press(CLOSED);
  };

  test("a second press on Save while the edit is saving does nothing", async () => {
    await openList();
    await press("Edit");
    holding = true;
    await press("Save");
    await press("Save");
    await release();
    expect(writes()).toEqual(["PATCH /idea-one1"]);
  });

  test("Esc closes the list and goes no further", async () => {
    await openList();
    let prevented = false, stopped = false;
    const holder = find((p) => typeof p.onKeyDown === "function" && p.id !== "workspace-composer" && !p.role);
    flushSync(() => propsOf(holder).onKeyDown({ target: holder, currentTarget: holder, key: "Escape", nativeEvent: { key: "Escape", defaultPrevented: false, preventDefault: () => { prevented = true; } }, stopPropagation: () => { stopped = true; } }));
    await settle();
    expect(propsOf(button(CLOSED))["aria-expanded"]).toBe(false);
    expect([prevented, stopped]).toEqual([true, true]);
  });
});

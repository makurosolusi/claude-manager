import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { isLongPaste, shortOf, splitPasted, withPasted } from "../src/attachments/pasted.text.ts";
import { SentText } from "../src/web/components/pointing.chip.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { DRAFT_SAVE_DELAY_MS, loadDraft, saveDraft } from "../src/web/lib/chat.draft.ts";
import { getReply, gist, setReply } from "../src/web/lib/chat.reply.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { installTinyDom, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

// A long paste in the chat box is a card beside the words: written, kept, sent and shown as one text form (T-2748).

const LONG = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n");

describe("the text form", () => {
  test("over 1,000 characters or 12 lines is long; 999 characters on 3 lines and only spaces are not", () => {
    expect(isLongPaste(LONG)).toBe(true);
    expect(isLongPaste("x".repeat(1001))).toBe(true);
    expect(isLongPaste(`${"x".repeat(333)}\n${"y".repeat(332)}\n${"z".repeat(332)}`)).toBe(false);
    expect(isLongPaste(" \n".repeat(600))).toBe(false);
  });
  test("what goes in comes out exactly", () => {
    const hard = ["a </pasted_content> b\n<pasted_content>\nc", "one\r\ntwo\r\n", "👍🏽 é\n\n", "x".repeat(300_000)];
    for (const words of ["", "look at this", "two\n\nparts\n"]) expect(splitPasted(withPasted(words, hard))).toEqual({ words, pasted: hard });
    expect(splitPasted("plain words")).toEqual({ words: "plain words", pasted: [] });
  });
  test("a cut transcript keeps what is there", () => {
    expect(splitPasted("hi\n\n<pasted_content>\nhalf of it")).toEqual({ words: "hi", pasted: ["half of it"] });
  });
  test("a short line takes the words, else the card's first line", () => {
    expect(shortOf(withPasted("see this", [LONG]))).toBe("see this");
    expect(shortOf(withPasted("", [LONG]))).toBe("line 1");
    expect(["\n## Meeting notes \nmore", "#include <stdio.h>", "#"].map((t) => shortOf(withPasted("", [t])))).toEqual(["Meeting notes", "#include <stdio.h>", "#"]);
    expect(gist(withPasted("", [LONG]))).toBe("line 1");
    setReply("chat-short", { id: "m1", mine: true, at: null, text: withPasted("see this", [LONG]) });
    expect(getReply("chat-short")!.text).toBe("see this");
    setReply("chat-short", null);
  });
  test("his sent message shows words and cards, never the raw form", () => {
    const html = renderToStaticMarkup(createElement(SentText, { text: withPasted("see this", [LONG]), children: (w: string) => w }));
    expect(html).toContain("see this");
    expect(html).toContain("200 lines");
    expect(html).not.toContain("pasted_content");
    expect(html).not.toContain("line 200");
  });
});

const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const names = ["fetch", "localStorage", "XMLHttpRequest"] as const;
const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const saved = new Map<string, string>();
const restores: (() => void)[] = [];
let uploads = 0;
let uploadStatus = 201;

beforeAll(() => {
  restores.push(installTinyDom());
  restores.push(stubDialog());
  Object.assign(Object.getPrototypeOf(tinyBox()), { focus() {}, setSelectionRange() {} });
  put("localStorage", {
    getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k),
    get length() { return saved.size; }, key: (i: number) => [...saved.keys()][i] ?? null,
  });
  put("XMLHttpRequest", class {
    upload = {}; status = 0; responseText = ""; url = ""; onload = () => {};
    open(_method: string, url: string) { this.url = url; }
    setRequestHeader() {}
    send(body: ArrayBuffer) {
      // A file goes in parts: one upload is counted per first part, and each answer says how much has arrived.
      const query = new URL(this.url, "http://box").searchParams;
      if (query.get("offset") === "0") uploads++;
      this.status = uploadStatus;
      this.responseText = JSON.stringify(uploadStatus === 201 ? { path: "uploads/long-message.md", received: Number(query.get("offset")) + body.byteLength } : { error: "disk full" });
      queueMicrotask(() => this.onload());
    }
  });
});
beforeEach(() => {
  saved.clear();
  uploads = 0;
  uploadStatus = 201;
  resetSession();
  put("fetch", async (url: string) => Response.json(url === "/api/session" ? { write: true, token: "t" } : { settings: [], divisions: [], open: [], discussed: [], deleted: [] }));
});
let root: Root | null = null;
let box: HTMLElement;
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
});
afterAll(async () => {
  await Bun.sleep(20);
  restores.reverse().forEach((f) => f());
  for (const [name, d] of real) {
    if (d) Object.defineProperty(globalThis, name, d);
    else delete (globalThis as unknown as Record<string, unknown>)[name];
  }
});

const settle = () => Bun.sleep(20);
interface Node { nodeName: string; textContent: string; childNodes: Node[] }
type Props = Record<string, any>;
const propsOf = (n: Node): Props => (Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] ?? {}) as Props;
const all = (n: Node = box as unknown as Node): Node[] => [n, ...n.childNodes.flatMap((c) => all(c))];
const find = (what: (p: Props, n: Node) => boolean): Node => {
  const hit = all().find((n) => what(propsOf(n), n));
  if (!hit) throw new Error("not on screen");
  return hit;
};
const button = (label: string) => {
  const name = label === "Send" ? "Send message" : label;
  return find((p, node) => node.nodeName === "BUTTON" && (p["aria-label"] === name || node.textContent === name));
};
const press = async (name: string) => { flushSync(() => propsOf(button(name)).onClick({ currentTarget: { closest: () => null } })); await settle(); };
const area = () => find((p) => p.id === "workspace-composer");
const value = (): string => propsOf(area()).value;
const type = async (text: string) => { flushSync(() => propsOf(area()).onChange({ target: { value: text } })); await settle(); };
/** Pastes `text`; returns whether the box's own paste was stopped. */
async function paste(text: string): Promise<boolean> {
  let stopped = false;
  flushSync(() => propsOf(area()).onPaste({ clipboardData: { files: [], getData: () => text }, preventDefault() { stopped = true; } }));
  await settle();
  return stopped;
}
/** The first card's Remove button, whatever its text starts with. */
const removeLabel = (): string => propsOf(find((p) => String(p["aria-label"]).startsWith("Remove pasted text")))["aria-label"];
const cards = (): string[] => all().filter((n) => propsOf(n)["data-pasted"] !== undefined).map((n) => n.textContent);
const shown = (): string => (box as unknown as Node).textContent;

let n = 0;
let sent: string[] = [];
async function open(over: Props = {}) {
  sent = [];
  const key: string = over.draftKey ?? `chat:paste-${++n}`;
  const attach = { items: [], notice: null, add: () => [], remove() {}, clear() {}, restore: () => 0, uploading: false, failed: false, rootId: "/p", ...over.attach };
  box = tinyBox();
  root = createRoot(box);
  const onSend = (text: string) => { sent.push(text); return over.result ?? undefined; };
  flushSync(() => root!.render(createElement(WorkspaceComposer, { working: false, onStop() {}, onNewChat() {}, meta: EMPTY_META, placeholder: "Reply", onSend, ...over, draftKey: key, attach } as never)));
  await settle();
  return key;
}
const close = async () => { flushSync(() => root!.unmount()); root = null; await settle(); };

describe("the card in the message box", () => {
  test("a long paste is a card, the box keeps what was typed", async () => {
    await open();
    await type("see this");
    expect(await paste(LONG)).toBe(true);
    expect(value()).toBe("see this");
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toContain("200 lines");
  });
  test("a short paste and only spaces go in the box as before", async () => {
    await open();
    expect(await paste("a\nb\nc")).toBe(false);
    expect(await paste(" ".repeat(2000))).toBe(false);
    expect(cards()).toHaveLength(0);
  });
  test("a paste over selected words takes them out", async () => {
    await open();
    await type("keep DROP keep");
    Object.assign(area(), { selectionStart: 5, selectionEnd: 10 });
    await paste(LONG);
    expect(value()).toBe("keep keep");
    expect(cards()).toHaveLength(1);
  });
  test("two cards in order; removing the first leaves the second", async () => {
    await open();
    await paste(`first\n${LONG}`);
    await paste(`second\n${LONG}`);
    expect(cards().map((c) => c.slice(0, 5))).toEqual(["first", "secon"]);
    await press("Remove pasted text: first");
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toStartWith("second");
  });
  test("a card alone can be sent, and is gone after", async () => {
    const key = await open();
    await paste(LONG);
    await press("Send");
    expect(sent).toEqual([withPasted("", [LONG])]);
    expect(cards()).toHaveLength(0);
    expect(loadDraft(key)?.text).toBeUndefined();
  });
  test("opened and edited, the edited text goes", async () => {
    await open();
    await paste(LONG);
    await press("Open and edit pasted text: line 1");
    const field = find((p, node) => node.nodeName === "TEXTAREA" && p["aria-label"] === "Pasted text");
    flushSync(() => propsOf(field).onChange({ target: { value: "edited" } }));
    await press("Done");
    await press("Send");
    expect(sent).toEqual([withPasted("", ["edited"])]);
  });
  test("an emptied card goes when closed", async () => {
    await open();
    await paste(LONG);
    await press("Open and edit pasted text: line 1");
    const field = find((p, node) => node.nodeName === "TEXTAREA" && p["aria-label"] === "Pasted text");
    flushSync(() => propsOf(field).onChange({ target: { value: "" } }));
    await press("Done");
    expect(cards()).toHaveLength(0);
  });
  test("Put in the message box moves the text to the cursor, and the card goes", async () => {
    await open();
    await type("ab");
    await paste(LONG);
    Object.assign(area(), { selectionStart: 1, selectionEnd: 1 });
    put("requestAnimationFrame", (f: () => void) => setTimeout(f, 0));
    await press("Open and edit pasted text: line 1");
    await press("Put in the message box");
    expect(value()).toBe(`a${LONG}b`);
    expect(cards()).toHaveLength(0);
  });
  test("Copy in a sent card gives the clipboard the exact text", async () => {
    let copied = "";
    const clip = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t: string) => { copied = t; } }, configurable: true });
    const text = `  <pasted_content>\r\n👍\n${LONG}\n`;
    box = tinyBox();
    root = createRoot(box);
    flushSync(() => root!.render(createElement(SentText, { text: withPasted("", [text]), children: (w: string) => w })));
    await press("Open pasted text: <pasted_content>");
    await press("Copy");
    expect(copied).toBe(text);
    if (clip) Object.defineProperty(navigator, "clipboard", clip);
    else delete (navigator as unknown as Record<string, unknown>).clipboard;
  });
  test("a side question carries the card's text", async () => {
    const asked: string[] = [];
    const short = Array.from({ length: 13 }, (_, i) => `row ${i}`).join("\n");
    await open({ working: true, onAside: (w: string) => { asked.push(w); } });
    await type("what is this");
    await paste(short);
    await press("Ask on the side");
    expect(asked).toEqual([withPasted("what is this", [short])]);
    expect(cards()).toHaveLength(0);
  });
  test("card and words are there after leaving and coming back", async () => {
    const key = await open();
    await type("see this");
    await paste(LONG);
    await close();
    await open({ draftKey: key });
    expect(value()).toBe("see this");
    expect(cards()).toHaveLength(1);
  });
  test("a failed send keeps the card and the words for the next visit, and a fill brings them back", async () => {
    const key = await open({ result: Promise.resolve(false) });
    await type("see this");
    await paste(LONG);
    await Bun.sleep(DRAFT_SAVE_DELAY_MS + 50); // the draft is saved a moment after he stops
    await press("Send");
    const message = sent[0]!;
    await close();
    expect(splitPasted(loadDraft(key)!.text)).toEqual({ words: "see this", pasted: [LONG] });
    await open({ draftKey: "chat:paste-fill", fill: { text: message, n: 1 } });
    expect(value()).toBe("see this");
    expect(cards()).toHaveLength(1);
  });
  test("over the limit, the largest card goes as a file and the other stays a card", async () => {
    const big = "x".repeat(40_000);
    await open();
    await type("see this");
    await paste(LONG);
    await paste(big);
    await press("Send");
    await settle(); // the file goes in parts
    expect(uploads).toBe(1);
    expect(sent).toHaveLength(1);
    const back = splitPasted(sent[0]!);
    expect(back.pasted).toEqual([LONG]);
    expect(back.words).toContain("long-message.md");
    expect(cards()).toHaveLength(0);
  });
  test("a file that cannot be saved sends nothing and keeps all", async () => {
    uploadStatus = 400;
    await open();
    await paste("x".repeat(40_000));
    await press("Send");
    expect(sent).toEqual([]);
    expect(cards()).toHaveLength(1);
    expect(shown()).toContain("Disk full");
  });
  test("a card removed while the files are saved: nothing goes, the box says so, the next press sends", async () => {
    await open();
    await type("see this");
    await paste("x".repeat(40_000));
    flushSync(() => propsOf(button("Send")).onClick({}));
    flushSync(() => propsOf(button(removeLabel())).onClick({ currentTarget: { closest: () => null } }));
    await settle();
    await settle();
    expect(sent).toEqual([]);
    expect(shown()).toContain("Not sent: a pasted text changed while it was being saved. Send again.");
    await press("Send");
    expect(sent).toEqual(["see this"]);
  });
  test("a very large draft comes back as its two cards", async () => {
    const big = [`first\n${"a".repeat(1_500_000)}`, `second\n${"b".repeat(1_500_000)}`];
    saveDraft("chat:paste-big", withPasted("see this", big), []);
    await open({ draftKey: "chat:paste-big" });
    expect(value()).toBe("see this");
    expect(cards().map((c) => c.slice(0, 5))).toEqual(["first", "secon"]);
  });
  test("a draft the browser cannot keep: a line says so, the older draft stays; shorter text saves and the line goes", async () => {
    const line = "Too large to keep as a draft.";
    const roomy = localStorage.setItem;
    localStorage.setItem = (k, v) => { if (v.length > 5_000) throw new Error("QuotaExceededError"); roomy(k, v); };
    try {
      const key = await open();
      await type("the older one");
      await Bun.sleep(DRAFT_SAVE_DELAY_MS + 50);
      expect(shown()).not.toContain(line);
      await paste("x".repeat(6_000));
      await Bun.sleep(DRAFT_SAVE_DELAY_MS + 50);
      expect(shown()).toContain(line);
      expect(loadDraft(key)?.text).toBe("the older one");
      await press(removeLabel());
      await Bun.sleep(DRAFT_SAVE_DELAY_MS + 50);
      expect(shown()).not.toContain(line);
    } finally {
      localStorage.setItem = roomy;
    }
  });
  test("with no project folder, cards over the limit say it is too long", async () => {
    await open({ attach: { rootId: undefined } });
    await paste("x".repeat(40_000));
    expect(shown()).toContain("too long");
    expect(propsOf(button("Send")).disabled).toBe(true);
  });
});

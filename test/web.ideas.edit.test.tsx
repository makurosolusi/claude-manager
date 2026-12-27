import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { Idea } from "../src/ideas/ideas.types.ts";
import { IdeasPanel } from "../src/web/components/workspace.ideas.tsx";
import { overOwnDrop } from "../src/web/components/workspace.ideas.edit.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import type { IdeaBox } from "../src/web/lib/ideas.use.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// Editing an idea changes its pictures as well as its text (T-1515).

const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const names = ["fetch", "localStorage", "XMLHttpRequest"] as const;
const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const saved = new Map<string, string>();
let restore = (): void => undefined;

interface Call { method: string; path: string; body: Record<string, any> }
let calls: Call[] = [];
let answer: (c: Call) => unknown;
let uploads = 0;
/** How the next upload ends. */
let upload: "done" | "failed" | "never" = "done";

/** Uploads left unanswered, ended after their test: one left running holds the page's only place and tries again later. */
const held: FakeXhr[] = [];
class FakeXhr {
  upload = {};
  status = 0;
  responseText = "";
  onload = () => {};
  onerror = () => {};
  open() {}
  setRequestHeader() {}
  send() {
    const n = ++uploads;
    if (upload === "never") return void held.push(this);
    this.status = upload === "done" ? 200 : 500;
    this.responseText = JSON.stringify(upload === "done" ? { id: `staged-${n}` } : { error: "disk full" });
    setTimeout(() => this.onload(), 1);
  }
}

const picture = (sha: string) => ({ sha, mime: "image/png", name: `${sha}.png`, thumb: `data:image/jpeg;base64,${sha}`, bytes: 1 });
const idea = (over: Partial<Idea> = {}): Idea =>
  ({ id: "idea-0001", project: "/p", text: "[Image 1] and [Image 2] differ", pos: 1, rev: 4, createdAt: 0, updatedAt: 0, discussedAt: null, sentUuid: null, deletedAt: null, pictures: [picture("aaa"), picture("bbb")], ...over });

beforeAll(() => {
  restore = installTinyDom();
  Object.assign(Object.getPrototypeOf(tinyBox()), { focus() {}, setSelectionRange() {} });
  put("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) });
  put("XMLHttpRequest", FakeXhr);
});
beforeEach(() => {
  saved.clear();
  calls = [];
  uploads = 0;
  upload = "done";
  resetSession();
  answer = (c) => ({ idea: idea({ text: String(c.body.text ?? ""), rev: 5 }) });
  put("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ write: true, token: "t" });
    const c: Call = { method: init?.method ?? "GET", path: url, body: init?.body ? JSON.parse(String(init.body)) : {} };
    if (url.endsWith("/pictures/purged")) return new Response(null, { status: 404 });
    if (c.method === "GET") return Response.json({ open: [], discussed: [], deleted: [], settings: [], roots: [] });
    calls.push(c);
    const a = await answer(c);
    if (typeof a === "number") return Response.json({ error: `refused ${a}` }, { status: a });
    const refused = a as { error?: string };
    return Response.json(a, { status: refused.error ? 404 : 200 });
  });
});

let root: Root | null = null;
let box: HTMLElement;
let works: Promise<unknown>[] = [];
afterEach(async () => {
  flushSync(() => root?.unmount());
  root = null;
  upload = "failed"; // also for the ones still waiting for their turn
  for (const xhr of held.splice(0)) xhr.send();
  await settle();
});
afterAll(async () => {
  await Bun.sleep(20);
  restore();
  for (const [name, d] of real) {
    if (d) Object.defineProperty(globalThis, name, d);
    else delete (globalThis as unknown as Record<string, unknown>)[name];
  }
});

const settle = () => Bun.sleep(15);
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
const area = () => find((_, n) => n.nodeName === "TEXTAREA");
const value = (): string => propsOf(area()).value;
const form = () => find((p) => p["data-own-drop"] === "");
const png = (name = "shot.png") => new File(["x"], name, { type: "image/png" });
const paste = async (...files: File[]) => {
  let prevented = false;
  // What a browser gives a textarea and the tiny page does not: its text on the first draw, and a cursor at the end.
  Object.assign(area(), { value: value(), selectionStart: value().length, selectionEnd: value().length });
  flushSync(() => propsOf(form()).onPaste({ target: area(), currentTarget: form(), clipboardData: { files, getData: () => "" }, preventDefault: () => { prevented = true; } }));
  await settle();
  return prevented;
};
const off = (): boolean => propsOf(button("Save")).disabled;
const kept = () => JSON.parse(saved.get("cm.idea.edit.idea-0001") ?? "null");

async function show(over: Partial<Idea> = {}) {
  box = tinyBox();
  root = createRoot(box);
  works = [];
  const act = (work: () => Promise<unknown>) => void works.push(work());
  flushSync(() => root!.render(createElement(IdeasPanel, {
    list: { open: [idea(over)], discussed: [], deleted: [] }, box: {} as IdeaBox, act, readOnly: false, onDeleted() {}, onBoth: () => void works.push(Promise.resolve("both")),
  })));
  await settle();
}
const edit = async (over: Partial<Idea> = {}) => { await show(over); await press("Edit"); };
const save = async () => { await press("Save"); await Promise.all(works); };

describe("editing an idea's pictures", () => {
  test("its stored pictures are there at once, and go back as they are", async () => {
    await edit();
    expect(box.textContent).toContain("aaa.png");
    await save();
    expect(calls[0]!.body.pictures).toEqual([{ sha: "aaa", name: "aaa.png", thumb: "data:image/jpeg;base64,aaa" }, { sha: "bbb", name: "bbb.png", thumb: "data:image/jpeg;base64,bbb" }]);
  });

  test("removing one takes its mark along and renumbers the rest", async () => {
    await edit();
    await press("Remove aaa.png");
    expect(value()).toBe("and [Image 1] differ");
    await save();
    expect(calls[0]!.body.text).toBe("and [Image 1] differ");
    expect(calls[0]!.body.pictures).toMatchObject([{ sha: "bbb" }]);
  });

  test("a pasted picture gets the next mark, is uploaded and goes after the stored ones", async () => {
    await edit();
    expect(await paste(png())).toBe(true);
    expect(value()).toBe("[Image 1] and [Image 2] differ [Image 3] "); // the message box's insertion leaves a space after a mark
    await save();
    expect(calls[0]!.body.pictures).toMatchObject([{ sha: "aaa" }, { sha: "bbb" }, { id: "staged-1", name: "shot.png" }]);
    expect(saved.has("cm.idea.edit.idea-0001")).toBe(false);
  });

  test("another kind of file is refused with a line and never uploaded", async () => {
    await edit();
    await paste(new File(["x"], "notes.pdf", { type: "application/pdf" }));
    expect(box.textContent).toContain("Only pictures can go in an idea: notes.pdf was not added.");
    expect(uploads).toBe(0);
    expect(calls).toEqual([]);
  });

  test.each([["never", "A picture is still uploading."], ["failed", "A picture did not upload. Remove it to save."]] as const)("Save is off while an upload is %s", async (state, why) => {
    upload = state;
    await edit();
    await paste(png());
    expect(off()).toBe(true);
    expect(box.textContent).toContain(why);
  });

  test("Save is off once neither text nor picture is left", async () => {
    await edit({ text: "", pictures: [picture("aaa")] });
    expect(off()).toBe(false);
    await press("Remove aaa.png");
    expect(off()).toBe(true);
  });

  test("an unsaved edit survives a reload, finished pictures included; Cancel throws it away", async () => {
    await edit();
    await press("Remove aaa.png");
    await paste(png());
    expect(kept().images.map((i: { id: string }) => i.id)).toEqual(["sha:bbb", "staged-1"]);
    flushSync(() => root!.unmount());
    await show();
    expect(value()).toBe("and [Image 1] differ [Image 2] ");
    await save();
    expect(calls[0]!.body.pictures).toMatchObject([{ sha: "bbb" }, { id: "staged-1" }]);
  });

  test("Cancel forgets it", async () => {
    await edit();
    await press("Remove aaa.png");
    await press("Cancel");
    expect(saved.size).toBe(0);
  });

  test("an edit kept before pictures could be edited opens with the idea's own", async () => {
    saved.set("cm.idea.edit.idea-0001", JSON.stringify({ text: "old words", rev: 4 }));
    await show();
    expect(value()).toBe("old words");
    expect(box.textContent).toContain("bbb.png");
  });

  test("an expired upload says so and blocks only until removed; the stored picture stays", async () => {
    saved.set("cm.idea.edit.idea-0001", JSON.stringify({ text: "x", rev: 4, images: [{ id: "sha:aaa" }, { id: "staged-old", name: "late.png", at: 0 }] }));
    await show();
    expect(box.textContent).toContain("Image expired, paste it again");
    expect(off()).toBe(true);
    await press("Remove late.png");
    await save();
    expect(calls[0]!.body.pictures).toMatchObject([{ sha: "aaa" }]);
  });

  test("an idea changed elsewhere keeps both, his with its pictures", async () => {
    answer = (c) => (c.method === "PATCH" && c.body.text !== undefined ? 409 : { idea: idea({ id: String(c.body.id ?? "idea-0001") }) });
    await edit();
    await paste(png());
    await save();
    const created = calls.find((c) => c.method === "POST")!;
    expect(created.body.pictures).toMatchObject([{ sha: "aaa" }, { sha: "bbb" }, { id: "staged-1" }]);
    expect(works).toHaveLength(2);
  });

  test("Ctrl+Enter saves", async () => {
    await edit();
    flushSync(() => propsOf(form()).onKeyDown({ target: area(), currentTarget: form(), key: "Enter", ctrlKey: true, metaKey: false, nativeEvent: {}, preventDefault() {} }));
    await Promise.all(works);
    expect(calls[0]!.method).toBe("PATCH");
  });

  test("keys and pastes from a viewer opened over the form (a portal) are not the form's", async () => {
    await edit();
    const outside = tinyBox();
    flushSync(() => propsOf(form()).onKeyDown({ target: outside, currentTarget: form(), key: "Enter", ctrlKey: true, metaKey: false, nativeEvent: {}, preventDefault() {} }));
    flushSync(() => propsOf(form()).onPaste({ target: outside, currentTarget: form(), clipboardData: { files: [png()], getData: () => "" }, preventDefault() {} }));
    await settle();
    expect(calls).toEqual([]);
    expect(uploads).toBe(0);
  });

  test.each(["never", "failed"] as const)("a picture whose upload is %s when the list closes comes back as one to add again", async (state) => {
    upload = state;
    await edit();
    await paste(png());
    const before = value();
    flushSync(() => root!.unmount());
    await show();
    expect(box.textContent).toContain("shot.png");
    expect(box.textContent).toContain("Image expired, paste it again");
    expect(value()).toBe(before);
    expect(off()).toBe(true);
  });

  test("a kept stored picture that is gone for good is shown as missing and left out, so the rest saves", async () => {
    saved.set("cm.idea.edit.idea-0001", JSON.stringify({ text: "[Image 1] and [Image 2] differ", rev: 4, images: [{ id: "sha:purged" }, { id: "sha:bbb" }] }));
    await show();
    expect(box.textContent).toContain("Image expired, paste it again");
    await save();
    expect(calls[0]!.body).toMatchObject({ text: "and [Image 1] differ", pictures: [{ sha: "bbb" }] });
    expect(calls[0]!.body.pictures).toHaveLength(1);
  });

  test("nothing can be changed while saving", async () => {
    answer = () => new Promise(() => {});
    await edit({ id: "idea-hang" }); // never answered: a row's save in flight is remembered for the whole run
    await press("Save");
    expect(propsOf(find((_, n) => n.nodeName === "FIELDSET")).disabled).toBe(true);
    await paste(png());
    expect(uploads).toBe(0);
  });

  test.each(["Save", "Cancel"])("after %s the focus is on the row's Edit button", async (name) => {
    const proto = Object.getPrototypeOf(tinyBox()) as { focus: () => void };
    const focused: string[] = [];
    proto.focus = function (this: Node) { focused.push(this.textContent); };
    try {
      await edit();
      await press(name);
      await Promise.all(works);
      await settle();
      expect(focused.at(-1)).toBe("Edit");
    } finally {
      proto.focus = () => {};
    }
  });

  test("an upload the server no longer has is marked to add again, not reported raw", async () => {
    answer = () => ({ error: "attachment staged-1 not found" });
    await edit();
    await paste(png());
    await save();
    await settle();
    expect(box.textContent).toContain("Image expired, paste it again");
    expect(value()).toBe("[Image 1] and [Image 2] differ [Image 3] ");
  });

  test("the form is scrolled into view when it opens and when a picture is added", async () => {
    const proto = Object.getPrototypeOf(tinyBox()) as { scrollIntoView?: (o: unknown) => void };
    const seen: unknown[] = [];
    proto.scrollIntoView = (o) => void seen.push(o);
    try {
      await edit();
      expect(seen.at(-1)).toEqual({ block: "nearest" });
      const opened = seen.length;
      await paste(png());
      expect(seen.length).toBe(opened + 1);
    } finally {
      delete proto.scrollIntoView;
    }
  });

  test("a drag over the form is the form's, elsewhere it is not", async () => {
    await edit();
    const own = { closest: () => ({}) }, other = { closest: () => null };
    const d = document as unknown as { elementsFromPoint?: () => object[] };
    try {
      d.elementsFromPoint = () => [other, own];
      expect(overOwnDrop({ clientX: 1, clientY: 1 })).toBe(true);
      d.elementsFromPoint = () => [other];
      expect(overOwnDrop({ clientX: 1, clientY: 1 })).toBe(false);
    } finally {
      delete d.elementsFromPoint;
    }
  });
});

describe("a row", () => {
  test("shows a title, the pictures' count and opens the full text in place", async () => {
    await show({ text: "tolong tambahkan mode gelap untuk halaman laporan, karena malam silau", pictures: [] });
    const title = () => find((p) => p["aria-expanded"] !== undefined && p.title === "Tambahkan mode gelap untuk halaman laporan");
    expect(propsOf(title())["aria-expanded"]).toBe(false);
    flushSync(() => propsOf(title()).onClick({}));
    expect(propsOf(title())["aria-expanded"]).toBe(true);
    expect(box.textContent).toContain("karena malam silau");
  });

  test("one with only pictures is named by them", async () => {
    await show({ text: "[Image 1] [Image 2]" });
    expect(box.textContent).toContain("2 pictures");
  });
});

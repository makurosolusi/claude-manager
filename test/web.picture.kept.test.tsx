// T-337: after drawing, the preview shows the edited picture and Copy and Download give exactly that. Canvas and clipboard are stand-ins.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import { Lightbox } from "../src/web/components/chat.lightbox.tsx";
import { drawingOf, keepDrawing } from "../src/web/lib/picture.edit.ts";
import { commit, emptyHistory } from "../src/web/lib/screenshot.annotate.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

type Node = { childNodes: Node[]; nodeName: string; textContent: string; getAttribute?: (k: string) => string | null };

const WIDTH = 600, HEIGHT = 100;
const g = globalThis as unknown as Record<string, any>;
const copies: Record<string, Promise<Blob>>[] = [];
const live = new Map<string, Blob>();
let encodes = true, made = 0, seq = 0;

const context = (canvas: any) => new Proxy({ canvas } as Record<string, any>, {
  get: (o, k: string) => o[k] ?? (k === "drawImage" ? (...a: unknown[]) => { canvas.drawn = a.slice(1); } : k === "measureText" ? () => ({ width: 10 }) : () => {}),
  set: (o, k: string, v) => { o[k] = v; return true; },
});

let restore = () => {};
const before: Record<string, PropertyDescriptor | undefined> = {};
const realFetch = g.fetch, { createObjectURL, revokeObjectURL } = URL;
let proto: any;

beforeAll(() => {
  restore = installTinyDom();
  proto = Object.getPrototypeOf(tinyBox());
  proto.focus = () => {};
  proto.getContext = function () { return context(this); };
  proto.toBlob = function (this: any, done: (b: Blob | null) => void) {
    done(encodes ? new Blob([JSON.stringify({ w: this.width, h: this.height })], { type: "image/png" }) : null);
  };
  for (const k of ["navigator", "ClipboardItem", "createImageBitmap"]) before[k] = Object.getOwnPropertyDescriptor(g, k);
  Object.defineProperty(g, "navigator", { configurable: true, get: () => ({ clipboard: { write: async (items: { data: Record<string, Promise<Blob>> }[]) => { for (const i of items) { copies.push(i.data); await i.data["image/png"]; } } } }) });
  g.ClipboardItem = class { constructor(readonly data: Record<string, Promise<Blob>>) {} };
  g.createImageBitmap = async () => ({ width: WIDTH, height: HEIGHT });
  g.fetch = async () => new Response("png", { headers: { "content-type": "image/png" } });
  URL.createObjectURL = (b: Blob) => { const u = `blob:kept-${++made}`; live.set(u, b); return u; };
  URL.revokeObjectURL = (u: string) => { live.delete(u); };
});
afterAll(async () => {
  await settle();
  for (const [k, d] of Object.entries(before)) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
  g.fetch = realFetch;
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  for (const k of ["getContext", "toBlob"]) delete proto[k];
  restore();
});

const settle = () => new Promise((r) => setTimeout(r, 40));
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const nodes = () => all(g.document.body as Node);
const named = (label: string) => nodes().find((n) => n.getAttribute?.("aria-label") === label);
const button = (words: string) => nodes().find((n) => n.nodeName === "BUTTON" && (n.textContent === words || n.getAttribute?.("aria-label") === words));
const props = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as any;
const click = (words: string) => flushSync(() => props(button(words)!).onClick({ currentTarget: { focus() {} } }));
const editor = () => named("Edit picture");
const leave = () => flushSync(() => props(all(editor()!).find((n) => n.nodeName === "BUTTON" && n.textContent === "Close")!).onClick());
const json = async (b: Blob | Promise<Blob>) => JSON.parse(await (await b).text());
const src = () => props(nodes().find((n) => n.nodeName === "IMG")!).src as string;
const download = () => props(named("Download")!) as { href: string; download: string };
const title = () => nodes().find((n) => n.nodeName === "P" && n.textContent.startsWith("shot"))!.textContent;
const status = () => nodes().filter((n) => n.getAttribute?.("role") === "status").map((n) => n.textContent);
const ORIGINAL = { w: WIDTH, h: HEIGHT }, CROPPED = { w: 300, h: 80 };

/** Crops the picture in the open editor. */
function crop() {
  const canvas = named("Screenshot") as any;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: WIDTH, height: HEIGHT });
  const stage = nodes().find((n) => n.childNodes.includes(canvas))!;
  const at = (clientX: number, clientY: number) => ({ clientX, clientY, pointerId: 1, pointerType: "mouse", button: 0, target: canvas, currentTarget: { setPointerCapture() {} }, preventDefault() {}, shiftKey: false });
  flushSync(() => props(stage).onPointerDown(at(100, 10)));
  flushSync(() => props(stage).onPointerMove(at(400, 90)));
  flushSync(() => props(stage).onPointerUp(at(400, 90)));
}

let root: Root | null = null;
const pictures = (count = 1) => Array.from({ length: count }, () => ({ key: `kept${++seq}`, mime: "image/png", label: "shot.png" }));
function view(images = pictures(), over: Record<string, unknown> = {}) {
  const box = tinyBox();
  g.document.body.appendChild(box);
  root = createRoot(box);
  flushSync(() => root!.render(createElement(Lightbox, { images, start: 0, onClose: () => {}, ...over })));
  return images;
}
function closeViewer() {
  flushSync(() => root?.unmount());
  root = null;
  g.document.body.textContent = "";
}
async function edit(words = "Edit") {
  click(words);
  await settle();
}
async function cropAndLeave() {
  await edit();
  crop();
  leave();
  await settle();
}
/** Copy and Download both give the picture that is shown. */
async function expectGiven(picture: typeof ORIGINAL) {
  copies.length = 0;
  click("Copy image");
  await settle();
  expect(await json(copies[0]!["image/png"]!)).toEqual(picture);
  const link = download();
  expect(link.href).toBe(src());
  if (picture === ORIGINAL) expect([link.href.startsWith("blob:"), link.download]).toEqual([false, "shot.png"]);
  else {
    expect(await json(live.get(link.href)!)).toEqual(picture);
    expect(link.download).toBe("shot-edited.png");
  }
}

afterEach(async () => {
  closeViewer();
  await settle();
  expect(live.size).toBe(0);
  copies.length = 0; encodes = true;
  setCurrentLang("en");
});

describe("the preview after editing", () => {
  test("shows the cropped picture, and switches to the original and back", async () => {
    view();
    const address = src();
    await cropAndLeave();
    expect(editor()).toBeUndefined();
    expect(title()).toMatch(/^shot\.png · Edited · \d+ B$/);
    expect(button("Continue editing")).toBeDefined();
    await expectGiven(CROPPED);
    click("Show original");
    expect(src()).toBe(address);
    expect(title()).toBe("shot.png");
    expect(props(named("Open original in a new tab")!).href).toBe(address);
    await expectGiven(ORIGINAL);
    click("Show edited");
    expect(props(named("Open original in a new tab")!).href).toBe(address);
    await expectGiven(CROPPED);
  });

  test("the name can be cut, the words after it cannot, and an edited picture gives the line a phone row", async () => {
    view(pictures(2));
    const line = () => nodes().find((n) => n.nodeName === "P" && n.textContent.startsWith("shot"))!;
    expect(props(line()).className).not.toContain("max-sm:basis-full");
    await cropAndLeave();
    const [name, rest] = line().childNodes as [Node, Node];
    expect([name.textContent, props(name).className]).toEqual(["shot.png", "min-w-0 truncate"]);
    expect(rest.textContent).toMatch(/^ · Edited · \d+ B · 1 of 2$/);
    expect(props(rest).className).toContain("shrink-0");
    expect(props(line()).className).toContain("max-sm:basis-full");
  });

  test("the top bar is solid black and keeps its padding", () => {
    view();
    const bar = nodes().find((n) => n.childNodes.includes(button("Close")!))!;
    const classes = (props(bar).className as string).split(" ");
    expect(classes).toContain("p-2");
    expect(classes).toContain("bg-black");
  });

  test("the note lies over the picture's room, last in it, and takes no click", async () => {
    view(pictures(2));
    click("Copy image");
    await settle();
    const note = nodes().find((n) => n.getAttribute?.("role") === "status")!;
    const stage = nodes().find((n) => n.childNodes.includes(note))!;
    expect(stage.childNodes.at(-1)).toBe(note);
    expect(stage.childNodes.some((n) => n.nodeName === "IMG")).toBe(true);
    expect((props(note).className as string).split(" ")).toEqual(expect.arrayContaining(["pointer-events-none", "absolute", "bottom-3"]));
  });

  test("each picture of a list has its own result", async () => {
    view(pictures(2));
    await cropAndLeave();
    click("Next image");
    expect(button("Edit")).toBeDefined();
    expect(button("Show original")).toBeUndefined();
    expect(src().startsWith("blob:")).toBe(false);
    click("Previous image");
    expect(button("Continue editing")).toBeDefined();
    expect(await json(live.get(src())!)).toEqual(CROPPED);
  });

  test("a copied drawing stays while the viewer is open and is gone when it opens again", async () => {
    const images = view();
    await edit();
    crop();
    click("Copy");
    await settle();
    leave();
    await settle();
    await expectGiven(CROPPED);
    await edit("Continue editing");
    leave();
    await settle();
    closeViewer();
    view(images);
    expect(button("Edit")).toBeDefined();
    expect(button("Show original")).toBeUndefined();
    expect(src().startsWith("blob:")).toBe(false);
  });

  test("a drawing not copied is shown again by the next viewer and goes on", async () => {
    const images = view();
    await cropAndLeave();
    closeViewer();
    view(images);
    expect(await json(live.get(src())!)).toEqual(CROPPED);
    await edit("Continue editing");
    expect(named("Remove crop")).toBeDefined();
    flushSync(() => props(named("Remove crop")!).onClick());
    leave();
    await settle();
    expect(button("Edit")).toBeDefined();
    expect(button("Show original")).toBeUndefined();
    expect(src().startsWith("blob:")).toBe(false);
  });

  test("leaving without a mark changes nothing", async () => {
    view();
    const address = src();
    await edit();
    leave();
    expect(editor()).toBeUndefined();
    expect(src()).toBe(address);
    expect(button("Edit")).toBeDefined();
    expect(button("Show original")).toBeUndefined();
  });

  for (const [lang, why] of [["en", "Could not make the edited picture: PNG encoding failed"], ["id", "Hasil edit tidak bisa dibuat: PNG encoding failed"]] as const) {
    test(`a picture that cannot be made leaves the original and says why (${lang})`, async () => {
      const images = view();
      await edit();
      crop();
      encodes = false;
      setCurrentLang(lang);
      leave();
      await settle();
      expect(editor()).toBeUndefined();
      expect(status()).toEqual([why]);
      expect(src().startsWith("blob:")).toBe(false);
      expect(drawingOf(images[0]!.key)!.now).toHaveLength(1);
    });
  }

  test("Close pressed twice makes one result", async () => {
    view();
    await edit();
    crop();
    const start = made;
    leave();
    leave();
    await settle();
    expect(editor()).toBeUndefined();
    expect(made).toBe(start + 1);
  });

  test("a viewer closed while the picture is made opens nothing", async () => {
    view();
    await edit();
    crop();
    const start = made;
    leave();
    closeViewer();
    await settle();
    expect(made).toBe(start);
    expect(nodes().some((n) => n.nodeName === "IMG")).toBe(false);
  });

  /** Holds the note's long timers, to fire by hand; the rest run as usual. */
  async function withHeldTimers(run: (pending: Map<object, () => void>) => Promise<void>) {
    const real = { setTimeout: g.setTimeout, clearTimeout: g.clearTimeout };
    const pending = new Map<object, () => void>();
    g.setTimeout = (fn: () => void, ms: number) => {
      if (ms < 1000) return real.setTimeout(fn, ms);
      const timer = {};
      pending.set(timer, fn);
      return timer;
    };
    g.clearTimeout = (timer: object) => { if (!pending.delete(timer)) real.clearTimeout(timer); };
    try {
      await run(pending);
    } finally {
      Object.assign(g, real);
    }
  }
  const copyIcon = () => all(button("Copy image")!).map((n) => n.getAttribute?.("class")?.match(/lucide-(copy|check)/)?.[1]).find(Boolean);

  test("a copy that worked shows a check mark until the note goes, also when pressed twice", () =>
    withHeldTimers(async (pending) => {
      view(pictures(2));
      expect(copyIcon()).toBe("copy");
      click("Copy image");
      await settle();
      click("Copy image");
      await settle();
      expect([copyIcon(), status(), pending.size]).toEqual(["check", ["Copied"], 1]);
      flushSync(() => [...pending.values()][0]!());
      expect([copyIcon(), status()]).toEqual(["copy", []]);
      click("Copy image");
      await settle();
      click("Next image");
      expect(copyIcon()).toBe("copy");
    }));

  test("a copy that failed keeps the copy icon, also after one that worked", () =>
    withHeldTimers(async (pending) => {
      view();
      click("Copy image");
      await settle();
      encodes = false;
      click("Copy image");
      await settle();
      expect([copyIcon(), status().length, pending.size]).toEqual(["copy", 1, 1]);
      expect(status()).not.toEqual(["Copied"]);
    }));

  test("a new note replaces the earlier timer, and closing the viewer leaves none", () =>
    withHeldTimers(async (pending) => {
      view();
      click("Copy image");
      await settle();
      const [first] = pending.keys();
      click("Copy image");
      await settle();
      expect([pending.size, pending.has(first!)]).toEqual([1, false]);
      expect(status()).toEqual(["Copied"]);
      closeViewer();
      expect(pending.size).toBe(0);
      view();
      click("Copy image"); // closed before the copy is through
      closeViewer();
      await settle();
      expect(pending.size).toBe(0);
    }));

  test("without edit there is no Edit and no Show original, even with a kept drawing", () => {
    const images = pictures();
    keepDrawing(images[0]!.key, commit(emptyHistory(), [{ type: "crop", x: 0, y: 0, w: 10, h: 10 } as never])).png = new Blob(["x"]);
    view(images, { edit: false });
    expect(button("Edit")).toBeUndefined();
    expect(button("Continue editing")).toBeUndefined();
    expect(button("Show original")).toBeUndefined();
    expect(src().startsWith("blob:")).toBe(false);
  });
});

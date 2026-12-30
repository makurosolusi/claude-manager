// T-2158: Edit in the picture preview. The tiny DOM has no layout or events, so canvas, clipboard and keys are stand-ins here.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { Lightbox } from "../src/web/components/chat.lightbox.tsx";
import { ScreenshotEditor } from "../src/web/components/screenshot.editor.tsx";
import type { Source } from "../src/web/lib/screenshot.render.ts";
import { onPictureAgain } from "../src/web/lib/picture.again.ts";
import { drawingOf, editedName, keepDrawing, KEPT_DRAWINGS, pictureSource } from "../src/web/lib/picture.edit.ts";
import { emptyHistory } from "../src/web/lib/screenshot.annotate.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

type Node = { childNodes: Node[]; nodeName: string; textContent: string; getAttribute?: (k: string) => string | null };
type Listener = (e: object) => void;
/** Longer than the 4096 px the finishing button keeps to, so a capped copy would show. */
const WIDTH = 6000, HEIGHT = 100;

const g = globalThis as unknown as Record<string, any>;
const listeners: { fn: Listener; capture: boolean }[] = [];
const copies: Record<string, Promise<Blob>>[] = [];
const saved: { name: string; blob: Blob }[] = [];
const blobs = new Map<string, Blob>();
let fetched = 0, encodes = true, clipboard = true, made = 0;
let answer: () => Promise<Response> = async () => new Response("png", { headers: { "content-type": "image/png" } });

/** A canvas context that takes every call, logs it with the pen held then, and remembers the last drawImage. */
const context = (canvas: any) => new Proxy({ canvas } as Record<string, any>, {
  get: (o, k: string) => o[k] ?? ((...a: any[]) => {
    (canvas.ops ??= []).push({ op: k, args: a, width: o.lineWidth, font: o.font });
    if (k === "drawImage") canvas.drawn = a.slice(1);
    return k === "measureText" ? { width: 10 } : undefined;
  }),
  set: (o, k: string, v) => { o[k] = v; return true; },
});

let restore = () => {};
const before: Record<string, PropertyDescriptor | undefined> = {};
const realFetch = g.fetch, { createObjectURL, revokeObjectURL } = URL;
let proto: any;

// The viewer's code is downloaded by itself (chat.lightbox.tsx): these expect it on screen at once.
beforeAll(() => Lightbox.preload());
beforeAll(() => {
  restore = installTinyDom();
  proto = Object.getPrototypeOf(tinyBox());
  proto.focus = () => {};
  proto.getContext = function () { return context(this); };
  proto.toBlob = function (this: any, done: (b: Blob | null) => void) {
    done(encodes ? new Blob([JSON.stringify({ w: this.width, h: this.height, from: this.drawn })], { type: "image/png" }) : null);
  };
  proto.click = function (this: any) { saved.push({ name: this.download, blob: blobs.get(this.href)! }); };
  g.window.addEventListener = (type: string, fn: Listener, capture?: boolean) => { if (type === "keydown") listeners.push({ fn, capture: capture === true }); };
  g.window.removeEventListener = (type: string, fn: Listener) => { const i = listeners.findIndex((l) => l.fn === fn); if (type === "keydown" && i >= 0) listeners.splice(i, 1); };
  for (const k of ["navigator", "ClipboardItem", "createImageBitmap", "Image"]) before[k] = Object.getOwnPropertyDescriptor(g, k);
  Object.defineProperty(g, "navigator", { configurable: true, get: () => (clipboard ? { clipboard: { write: async (items: { data: Record<string, Promise<Blob>> }[]) => { for (const i of items) { copies.push(i.data); await i.data["image/png"]; } } } } : {}) });
  g.ClipboardItem = class { constructor(readonly data: Record<string, Promise<Blob>>) {} };
  g.createImageBitmap = async () => ({ width: WIDTH, height: HEIGHT });
  g.fetch = async () => { fetched++; return answer(); };
  URL.createObjectURL = (b: Blob) => { const u = `blob:${++made}`; blobs.set(u, b); return u; };
  URL.revokeObjectURL = () => {};
});
afterAll(async () => {
  await settle();
  for (const [k, d] of Object.entries(before)) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
  g.fetch = realFetch;
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  for (const k of ["getContext", "toBlob", "click"]) delete proto[k];
  restore();
});

const settle = () => new Promise((r) => setTimeout(r, 40));
const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
const nodes = () => all(g.document.body as Node);
const named = (label: string) => nodes().find((n) => n.getAttribute?.("aria-label") === label);
const button = (words: string) => nodes().find((n) => n.nodeName === "BUTTON" && (n.textContent === words || n.getAttribute?.("aria-label") === words));
const role = (r: string) => nodes().filter((n) => n.getAttribute?.("role") === r).map((n) => n.textContent);
const props = (n: Node) => Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as any;
const click = (words: string) => flushSync(() => props(button(words)!).onClick({ currentTarget: { focus() {} } }));

/** A key as the browser delivers it to the window: the capture listeners first, and no further when one stops it. */
function key(name: string, mod: { metaKey?: boolean } = {}) {
  const seen = { prevented: false, stopped: false };
  const e = { key: name, ...mod, preventDefault: () => { seen.prevented = true; }, stopPropagation: () => { seen.stopped = true; } };
  flushSync(() => {
    for (const l of listeners.filter((x) => x.capture)) l.fn(e);
    if (!seen.stopped) for (const l of listeners.filter((x) => !x.capture)) l.fn(e);
  });
  return seen;
}

/** Drags on the editor's canvas, shown at the picture's own size. */
function drag(from: [number, number], to: [number, number]) {
  const canvas = named("Screenshot") as any;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: WIDTH, height: HEIGHT });
  Object.assign(canvas, { width: WIDTH, height: HEIGHT }); // the tiny DOM keeps React's attributes apart from the properties
  const stage = nodes().find((n) => n.childNodes.includes(canvas))!;
  const at = ([clientX, clientY]: [number, number]) => ({ clientX, clientY, pointerId: 1, pointerType: "mouse", button: 0, target: canvas, currentTarget: { setPointerCapture() {} }, preventDefault() {}, shiftKey: false });
  flushSync(() => props(stage).onPointerDown(at(from)));
  flushSync(() => props(stage).onPointerMove(at(to)));
  flushSync(() => props(stage).onPointerUp(at(to)));
}

let root: Root | null = null, closed = 0, seq = 0;
/** A viewer on one picture; every test has its own id, so no kept drawing carries over. */
function show(over: Record<string, unknown> = {}, lightbox: Record<string, unknown> = {}) {
  closed = 0;
  const box = tinyBox();
  g.document.body.appendChild(box); // an embedded viewer draws in its own place, not in a portal
  root = createRoot(box);
  const images = [{ key: `k${++seq}`, mime: "image/png", label: "shot.png", ...over }];
  flushSync(() => root!.render(createElement(Lightbox, { images, start: 0, onClose: () => { closed++; flushSync(() => root!.render(null)); }, ...lightbox })));
  return images[0]!;
}
async function open(over: Record<string, unknown> = {}, lightbox: Record<string, unknown> = {}) {
  const image = show(over, lightbox);
  click("Edit");
  await settle();
  return image;
}
const editor = () => named("Edit picture");
/** The toolbar's leaving button; the viewer under it has a "Close" of its own. */
const leave = () => flushSync(() => props(all(editor()!).find((n) => n.nodeName === "BUTTON" && n.textContent === "Close")!).onClick());
const json = async (b: Blob | Promise<Blob>) => JSON.parse(await (await b).text());

afterEach(async () => {
  flushSync(() => root?.unmount());
  root = null;
  await settle();
  g.document.body.textContent = "";
  copies.length = 0; saved.length = 0; fetched = 0; encodes = true; clipboard = true;
  answer = async () => new Response("png", { headers: { "content-type": "image/png" } });
  setCurrentLang("en");
});

describe("editing from the preview", () => {
  test("opens on Crop, and Copy puts one full-size PNG on the clipboard in the click itself", async () => {
    await open();
    expect(props(button("Crop")!)["aria-pressed"]).toBe(true);
    click("Box");
    drag([10, 10], [60, 60]);
    click("Copy");
    expect(copies).toHaveLength(1); // written before anything was awaited
    expect(Object.keys(copies[0]!)).toEqual(["image/png"]);
    expect(await json(copies[0]!["image/png"]!)).toMatchObject({ w: WIDTH, h: HEIGHT });
    await settle();
    expect(button("Copied")).toBeDefined();
    expect(editor()).toBeDefined();
  });

  test("Cmd+C copies, and Download saves only the cropped part", async () => {
    await open();
    drag([100, 10], [400, 90]);
    expect(key("c", { metaKey: true })).toEqual({ prevented: true, stopped: true });
    click("Download");
    await settle();
    expect(copies).toHaveLength(1);
    expect(saved[0]!.name).toBe("shot-edited.png");
    expect(await json(saved[0]!.blob)).toEqual({ w: 300, h: 80, from: [100, 10, 300, 80, 0, 0, 300, 80] });
  });

  test("with a message box the finishing button hands it the file and closes editor and viewer", async () => {
    const got: File[] = [];
    const off = onPictureAgain((p) => { got.push(p as File); });
    await open({ file: "my/photo.jpg" });
    click("Attach to chat");
    await settle();
    off();
    expect(got.map((f) => [f.name, f.type])).toEqual([["myphoto-edited.png", "image/png"]]);
    expect(closed).toBe(1);
    expect(editor()).toBeUndefined();
  });

  test("without a message box there is no finishing button and Copy is the main one", async () => {
    await open();
    expect(button("Attach to chat")).toBeUndefined();
    expect(props(button("Copy")!).className).toContain("bg-primary");
  });

  for (const [where, lightbox] of [["as a dialog", {}], ["embedded", { embedded: true }]] as const) {
    test(`Esc ${where}: deselects, then returns to the viewer, then closes it`, async () => {
      await open({}, lightbox);
      drag([100, 10], [400, 90]); // a crop, picked
      expect(key("Escape")).toEqual({ prevented: true, stopped: true });
      expect(editor()).toBeDefined();
      expect(key("Escape").stopped).toBe(true);
      await settle(); // the editor stays until the kept picture is made
      expect(editor()).toBeUndefined();
      expect(closed).toBe(0);
      if ("embedded" in lightbox) flushSync(() => props(named("Image viewer: shot.png")!).onKeyDown({ key: "Escape", preventDefault() {}, stopPropagation() {} }));
      else key("Escape");
      expect(closed).toBe(1);
    });
  }

  test("while editing, keys and events stay in the editor: the viewer neither zooms nor closes", async () => {
    await open();
    for (const k of ["+", "-", "0", "ArrowLeft"]) expect(key(k).prevented).toBe(false);
    expect(named("Zoom level")!.textContent).toBe("100%");
    expect(props(named("Image viewer: shot.png")!).className).toContain("invisible");
    let stopped = 0;
    const around = nodes().find((n) => n.childNodes.includes(editor()!))!;
    for (const on of ["onKeyDown", "onPointerDown", "onClick"]) props(around)[on]({ stopPropagation: () => { stopped++; } });
    expect(stopped).toBe(3);
  });

  test("a picture on another site that refuses says so, in both languages, and opens nothing", async () => {
    answer = async () => { throw new TypeError("Failed to fetch"); };
    await open({ src: "https://example.com/a.png" });
    expect(role("status")).toEqual(["This picture is on another site that does not allow editing it here. Download it first."]);
    expect(editor()).toBeUndefined();
    click("Copy image");
    await settle();
    expect(role("status")).toEqual(["This picture is on another site that does not allow copying it here. Download it first."]);
    setCurrentLang("id");
    click("Edit");
    await settle();
    expect(role("status")).toEqual(["Gambar ini ada di situs lain yang tidak mengizinkan edit di sini. Download dulu."]);
  });

  test("without a picture clipboard both Copy buttons point at Download, never at a raw error", async () => {
    clipboard = false;
    const why = "This browser copies pictures only on a secure address. Use Download.";
    show();
    click("Copy image");
    await settle();
    expect(role("status")).toEqual([why]);
    click("Edit");
    await settle();
    click("Copy");
    await settle();
    expect(role("alert")).toEqual([why]);
  });

  test("pressed twice it loads once; closed while loading it opens nothing", async () => {
    show();
    click("Edit");
    click("Edit");
    await settle();
    expect(fetched).toBe(1);
    expect(nodes().filter((n) => n.getAttribute?.("aria-label") === "Edit picture")).toHaveLength(1);
    flushSync(() => root!.unmount());
    show();
    click("Edit");
    click("Close");
    await settle();
    expect(editor()).toBeUndefined();
  });

  test("an export that fails is said in the toolbar and the drawing stays", async () => {
    await open();
    drag([100, 10], [400, 90]);
    encodes = false;
    click("Download");
    await settle();
    expect(role("alert")).toEqual(["Could not prepare the picture: PNG encoding failed"]);
    click("Copy");
    await settle();
    expect(role("alert")).toEqual(["Could not copy: PNG encoding failed"]);
    expect(markupOf(g.document.body)).toContain("300 × 80 px");
  });

  test("a drawing not taken is kept under Continue editing; once copied it goes with the viewer", async () => {
    const image = await open();
    drag([100, 10], [400, 90]);
    leave();
    await settle();
    click("Continue editing");
    await settle();
    expect(markupOf(g.document.body)).toContain("300 × 80 px");
    click("Copy");
    await settle();
    leave();
    await settle();
    expect(button("Continue editing")).toBeDefined();
    flushSync(() => root!.unmount());
    expect(drawingOf(image.key)).toBeUndefined();
  });

  for (const [lang, stays, goes] of [["en", "Close", "Cancel"], ["id", "Tutup", "Batal"]] as const) {
    test(`leaving says ${stays} where the drawing is kept and ${goes} where it is dropped`, () => {
      setCurrentLang(lang);
      const html = (keeps: boolean) => renderToStaticMarkup(createElement(ScreenshotEditor, { source: { width: 40, height: 30 } as Source, onCancel: () => {}, keeps }));
      expect(html(true)).toContain(`>${stays}</button>`);
      expect(html(true)).not.toContain(`>${goes}</button>`);
      expect(html(false)).toContain(`>${goes}</button>`);
    });
  }

  /** What the last repaint of the editor's canvas drew with `op`; the marks come before the selection frame. */
  const drew = (op: string): { args: any[]; width: number; font: string }[] => {
    const ops = (named("Screenshot") as any).ops as { op: string }[];
    return ops.slice(ops.findLastIndex((o) => o.op === "drawImage")).filter((o) => o.op === op) as never;
  };
  const boxWidths = () => drew("strokeRect").slice(0, 2).map((o) => o.width);

  test("a size changes the selected mark only, in one undo step, however often it is pressed", async () => {
    await open();
    click("Box");
    drag([10, 10], [600, 60]);
    drag([1000, 10], [1600, 60]);
    expect(boxWidths()).toEqual([32, 32]); // Medium is where the editor starts
    click("Select");
    drag([10, 30], [10, 30]);
    click("Size: Small");
    click("Size: Small");
    expect(boxWidths()).toEqual([20, 32]);
    click("Undo");
    expect(boxWidths()).toEqual([32, 32]);
  });

  test("a text just typed takes the size pressed next, and its frame grows with it", async () => {
    await open();
    click("Text");
    drag([100, 10], [100, 10]);
    const input = () => named("Annotation text")!;
    expect(props(input()).style.fontSize).toBe(192); // the canvas is shown at its own size
    flushSync(() => props(input()).onChange({ target: { value: "Halo" } }));
    flushSync(() => props(input()).onKeyDown({ key: "Enter", preventDefault() {} }));
    click("Size: Large");
    expect(drew("fillText").map((o) => o.font)).toEqual(["600 336px system-ui, sans-serif"]);
    expect(drew("strokeRect")[0]!.args).toEqual([100, 10, 10, 336 * 1.2]);
  });

  test("on a phone 18 cells share the grid, one size button steps through the sizes, and the X still says Remove crop", async () => {
    await open();
    drag([100, 10], [400, 90]);
    const grid = nodes().find((n) => n.getAttribute?.("class")?.includes("max-sm:grid-cols-9"))!;
    const cells = all(grid).filter((n) => n.nodeName === "BUTTON" && !props(n).className.includes("max-sm:hidden"));
    expect(cells).toHaveLength(18);
    const size = cells.find((n) => props(n).className.includes("sm:hidden"))!;
    const seen = [0, 1, 2].map(() => { flushSync(() => props(size).onClick()); return props(size)["aria-label"]; });
    expect(seen).toEqual(["Size: Large", "Size: Small", "Size: Medium"]);
    for (const cell of cells) expect(props(cell).className).toContain("max-sm:w-full");
    expect(props(named("Remove crop")!).title).toBe("Remove crop");
    flushSync(() => props(named("Remove crop")!).onClick());
    expect(named("Remove crop")).toBeUndefined();
  });

  test("the editor speaks Indonesian,and a caller with its own pencil gets no Edit", async () => {
    setCurrentLang("id");
    const off = onPictureAgain(() => {});
    show();
    click("Edit");
    await settle();
    for (const word of ["Pilih", "Kotak", "Potong", "Batalkan", "Tutup", "Salin", "Download", "Lampirkan ke chat", "Ukuran: Sedang", "Bebas"]) expect(button(word)).toBeDefined();
    expect(named("Edit gambar")).toBeDefined();
    off();
    flushSync(() => root!.unmount());
    setCurrentLang("en");
    show({}, { edit: false });
    expect(button("Edit")).toBeUndefined();
  });
});

describe("the helpers", () => {
  test("an SVG is drawn with its long side at least 1600 px", async () => {
    g.Image = class { naturalWidth = 40; naturalHeight = 20; src = ""; async decode() {} };
    answer = async () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } });
    expect(await pictureSource("/a.svg")).toMatchObject({ width: 1600, height: 800 });
  });

  test("the saved name, and only the newest drawings are kept", () => {
    expect(editedName("a\\b:c.tar.jpeg")).toBe("abc.tar-edited.png");
    expect(editedName("")).toBe("picture-edited.png");
    for (let i = 0; i <= KEPT_DRAWINGS; i++) keepDrawing(`kept-${i}`, emptyHistory());
    expect(drawingOf("kept-0")).toBeUndefined();
    expect(drawingOf(`kept-${KEPT_DRAWINGS}`)).toBeDefined();
  });
});

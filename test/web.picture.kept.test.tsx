// T-337: after drawing, the preview shows the edited picture and Copy and Download give exactly that. Canvas and clipboard are stand-ins.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement, useState, type ReactElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { Idea } from "../src/ideas/ideas.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { BlobLightbox, Lightbox } from "../src/web/components/chat.lightbox.tsx";
import { PeoplePicture } from "../src/web/components/people.file.tsx";
import { ShownList } from "../src/web/components/results.list.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { IdeasPanel } from "../src/web/components/workspace.ideas.tsx";
import type { IdeaBox } from "../src/web/lib/ideas.use.ts";
import { drawingOf, keepDrawing } from "../src/web/lib/picture.edit.ts";
import { commit, emptyHistory } from "../src/web/lib/screenshot.annotate.ts";
import { IMAGE_MAX_BYTES, IMAGES_PER_MESSAGE, useAttachments } from "../src/web/lib/workspace.attach.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { installTinyDom, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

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

// The viewer's code is downloaded by itself (chat.lightbox.tsx): these expect it on screen at once.
beforeAll(() => Promise.all([Lightbox.preload(), BlobLightbox.preload()]));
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

// T-463: a drawing stays on the picture it was made on, the editor works over a modal window, and a refused attach keeps it.
describe("a kept drawing belongs to one picture", () => {
  let undoStubs: (() => void)[] = [];
  beforeAll(() => {
    const undoDialog = stubDialog();
    const closest = proto.closest;
    proto.closest = function (this: any, selector: string) {
      if (selector !== "dialog[open]") return null;
      for (let n = this; n; n = n.parentNode) if (n.nodeName === "DIALOG" && n.open) return n;
      return null;
    };
    const xhr = g.XMLHttpRequest;
    // Uploads stay under way: these tests are about the box taking the picture, not about sending it.
    g.XMLHttpRequest = class { upload = {}; open() {} setRequestHeader() {} send() {} abort() {} };
    undoStubs = [undoDialog, () => { proto.closest = closest; g.XMLHttpRequest = xhr; }];
  });
  afterAll(() => undoStubs.forEach((undo) => undo()));

  function mount(element: ReactElement) {
    const box = tinyBox();
    g.document.body.appendChild(box);
    root = createRoot(box);
    flushSync(() => root!.render(element));
  }
  const untouched = () => {
    expect(button("Edit")).toBeDefined();
    expect(button("Continue editing")).toBeUndefined();
    expect(button("Show original")).toBeUndefined();
  };
  async function viewBlob(path: string, bytes: string) {
    mount(createElement(BlobLightbox, { pictures: [{ key: path, blob: new Blob([bytes], { type: "image/png" }), label: "shot.png" }], start: path, onClose: () => {} }));
    await settle();
  }

  test("case 1: another idea's first picture opens as it is", async () => {
    const idea = (id: string, sha: string): Idea => ({
      id, project: "/p", text: "[Image 1] too small", pos: 1, rev: 1, createdAt: 0, updatedAt: 0, discussedAt: null, sentUuid: null, deletedAt: null,
      pictures: [{ sha, mime: "image/png", name: "shot.png", thumb: "data:image/jpeg;base64,x", bytes: 1 }],
    });
    function openPicture(of: Idea) {
      mount(createElement(IdeasPanel, { list: { open: [of], discussed: [], deleted: [] }, box: {} as IdeaBox, act: () => {}, readOnly: true, onDeleted() {}, onBoth() {} }));
      flushSync(() => props(nodes().find((n) => n.nodeName === "BUTTON" && props(n)["aria-expanded"] !== undefined)!).onClick({}));
      flushSync(() => props(named("Open image 1")!).onClick({}));
    }
    openPicture(idea("idea-a", "sha-a"));
    await cropAndLeave();
    closeViewer();
    openPicture(idea("idea-b", "sha-b"));
    untouched();
    closeViewer();
    openPicture(idea("idea-a", "sha-a"));
    expect(button("Continue editing")).toBeDefined();
  });

  test("case 2 and 8: a rewritten file opens without the old edit, an unchanged one keeps it", async () => {
    await viewBlob("/x/shot.png", "first");
    await cropAndLeave();
    closeViewer();
    await viewBlob("/x/shot.png", "first");
    expect(button("Continue editing")).toBeDefined();
    closeViewer();
    await viewBlob("/x/shot.png", "other");
    untouched();
  });

  test("case 2 in the Results list: the row's picture, rewritten, opens without the old edit", async () => {
    let bytes = "one";
    const fetchBefore = g.fetch;
    g.fetch = async (u: string) => (String(u).endsWith("/api/session") ? Response.json({ write: true, token: "t" }) : new Response(bytes, { headers: { "content-type": "image/png" } }));
    const openRow = async () => {
      const results = [{ title: "shot.png", info: { real: "/r/shot.png", rel: null, project: null, preview: "image", size: bytes.length } }];
      mount(createElement(ShownList, { results: results as never, root: "/p" }));
      await settle();
      flushSync(() => props(nodes().find((n) => n.nodeName === "BUTTON" && n.textContent === "shot.png")!).onClick({}));
      await settle();
    };
    try {
      await openRow();
      await cropAndLeave();
      closeViewer();
      await openRow();
      expect(button("Continue editing")).toBeDefined();
      closeViewer();
      bytes = "other";
      await openRow();
      untouched();
    } finally {
      g.fetch = fetchBefore;
    }
  });

  /** A picture in the chat between people, opened large. */
  function peoplePicture(id: string) {
    const message = { mine: true, local: { url: "blob:people", progress: 1 }, file: { id, name: "image.png", size: 3 } };
    mount(createElement(PeoplePicture, { message: message as never, name: "Ana", now: 0, get: (async () => new Blob()) as never, bare: false }));
    flushSync(() => props(nodes().find((n) => n.nodeName === "BUTTON")!).onClick({}));
  }

  test("case 3: two files both called image.png do not share an edit", async () => {
    peoplePicture("file-1");
    await cropAndLeave();
    closeViewer();
    peoplePicture("file-2");
    untouched();
  });

  test("case 4: the editor is inside the open window, and Escape closes only the editor", async () => {
    const keys: ((e: object) => void)[] = [];
    const add = g.window.addEventListener;
    g.window.addEventListener = (type: string, fn: (e: object) => void) => { if (type === "keydown") keys.push(fn); };
    try {
      peoplePicture("file-3");
      await edit();
      expect(all(nodes().find((n) => n.nodeName === "DIALOG")!).includes(editor()!)).toBe(true);
      let prevented = false;
      // First press lets go of the tool, the second leaves the editor.
      for (let i = 0; i < 2; i++) flushSync(() => keys.at(-1)!({ key: "Escape", preventDefault: () => { prevented = true; }, stopPropagation() {} }));
      await settle();
      expect(prevented).toBe(true); // so the window's own Escape does not close it
    } finally {
      g.window.addEventListener = add;
    }
    expect(editor()).toBeUndefined();
    expect(nodes().some((n) => n.nodeName === "DIALOG")).toBe(true);
  });

  test("case 5: an embedded viewer outside a window puts the editor in the page", async () => {
    view(pictures(), { embedded: true });
    await edit();
    expect(g.document.body.childNodes).toContain((editor() as unknown as { parentNode: Node }).parentNode);
  });

  let attach: ReturnType<typeof useAttachments>;
  // An upload left under way would keep the page "busy uploading" for the test files that run after this one.
  afterEach(() => flushSync(() => attach?.clear()));
  /** The real message box with something beside it. */
  function Box({ children }: { children?: ReactNode }) {
    attach = useAttachments("/p");
    return createElement("div", null,
      createElement(WorkspaceComposer, { managerId: "m1", draftKey: "chat:box", onSend: () => {}, working: false, onStop: () => {}, onNewChat: () => {}, meta: EMPTY_META, attach, placeholder: "Reply" }),
      children);
  }
  /** The box with a chat picture open in the viewer. */
  function Chat({ images }: { images: ReturnType<typeof pictures> }) {
    const [open, setOpen] = useState(true);
    return createElement(Box, null, open && createElement(Lightbox, { images, start: 0, onClose: () => setOpen(false) }));
  }
  async function attachEdited(alreadyInBox: number) {
    const images = pictures();
    mount(createElement(Chat, { images }));
    await settle();
    flushSync(() => { if (alreadyInBox) attach.add(Array.from({ length: alreadyInBox }, (_, i) => new File(["x"], `in-${i}.png`, { type: "image/png" }))); });
    await edit();
    crop();
    click("Attach to chat");
    await settle();
    expect(editor()).toBeUndefined();
    expect(button("Edit")).toBeUndefined(); // the viewer closed
    const held = attach.items.length, notice = attach.notice;
    closeViewer();
    await settle();
    view(images);
    return { held, notice };
  }

  test("case 6: a full message box refuses, says why, and the drawing is still there", async () => {
    const { held, notice } = await attachEdited(IMAGES_PER_MESSAGE);
    expect(held).toBe(IMAGES_PER_MESSAGE);
    expect(notice).toBeTruthy();
    expect(button("Continue editing")).toBeDefined();
    expect(await json(live.get(src())!)).toEqual(CROPPED);
  });

  test("a picture from the chat between people is never offered to the message box; a chat picture is", async () => {
    const message = { mine: true, local: { url: "blob:people", progress: 1 }, file: { id: "file-private", name: "image.png", size: 3 } };
    mount(createElement(Box, null, createElement(PeoplePicture, { message: message as never, name: "Ana", now: 0, get: (async () => new Blob()) as never, bare: false })));
    await settle();
    flushSync(() => props(nodes().find((n) => n.nodeName === "BUTTON" && n.childNodes.some((c) => c.nodeName === "IMG"))!).onClick({}));
    await edit();
    crop();
    expect(button("Attach to chat")).toBeUndefined();
    expect(props(button("Copy")!).className).toContain("bg-primary");
    expect(button("Download")).toBeDefined();
    leave();
    await settle();
    expect(attach.items).toHaveLength(0);
    closeViewer();
    mount(createElement(Chat, { images: pictures() }));
    await settle();
    await edit();
    expect(button("Attach to chat")).toBeDefined();
  });

  test("a refused attach keeps the edit at its full size, not at the size made for the box", async () => {
    const toBlob = proto.toBlob;
    // Anything 300 px wide or more is over the box's limit, so what is made for the box is scaled down.
    proto.toBlob = function (this: any, done: (b: Blob) => void) {
      done(new Blob([JSON.stringify({ w: this.width, h: this.height }), " ".repeat(this.width >= 300 ? IMAGE_MAX_BYTES : 0)], { type: "image/png" }));
    };
    try {
      await attachEdited(IMAGES_PER_MESSAGE);
      expect(await json(live.get(src())!)).toEqual(CROPPED);
    } finally {
      proto.toBlob = toBlob;
    }
  });

  test("case 7: a box with room takes the picture once, and the drawing goes", async () => {
    const { held } = await attachEdited(0);
    expect(held).toBe(1);
    untouched();
  });

  test("case 9: an empty or unreadable picture still opens, and the latest list wins", async () => {
    const unreadable = new Blob(["x"], { type: "image/png" });
    unreadable.arrayBuffer = () => Promise.reject(new Error("gone"));
    const viewer = (key: string, blob: Blob) => createElement(BlobLightbox, { pictures: [{ key, blob, label: `${key}.png` }], start: key, onClose: () => {} });
    mount(viewer("old", new Blob([])));
    flushSync(() => root!.render(viewer("new", unreadable)));
    await settle();
    expect(named("Image viewer: new.png")).toBeDefined();
    expect(named("Image viewer: old.png")).toBeUndefined();
    await cropAndLeave();
    closeViewer();
    mount(viewer("new", unreadable));
    await settle();
    untouched();
  });
});

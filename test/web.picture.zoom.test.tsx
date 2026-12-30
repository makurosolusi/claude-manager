// T-1137: the picture under a message opens the viewer, and the viewer's copy of it outlives the preview's address.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { BlobLightbox, Lightbox } from "../src/web/components/chat.lightbox.tsx";
import { PathPreviews } from "../src/web/components/chat.preview.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import type { FileInfo } from "../src/web/lib/chat.paths.lookup.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const picture = (n: string): FileInfo => ({ real: `/p/${n}`, dir: false, size: 2048, preview: "image", open: true, project: "/p", rel: n });

// The viewer's code is downloaded by itself (chat.lightbox.tsx): these expect it on screen at once.
beforeAll(() => Promise.all([Lightbox.preload(), BlobLightbox.preload()]));

describe("a picture preview", () => {
  const realFetch = globalThis.fetch;
  const { createObjectURL, revokeObjectURL } = URL;
  const alive = new Set<string>();
  let restore = () => {};
  let made = 0;
  beforeAll(() => {
    restore = installTinyDom();
    // The viewer focuses its Close button; the tiny DOM has no focus of its own.
    Object.getPrototypeOf(tinyBox()).focus = () => {};
    resetSession();
    URL.createObjectURL = () => { const u = `blob:${++made}`; alive.add(u); return u; };
    URL.revokeObjectURL = (u: string) => { alive.delete(u); };
    globalThis.fetch = (async (url: string) => (String(url).startsWith("/api/session") ? Response.json({ write: true, token: "t".repeat(8), local: true }) : new Response("png"))) as never;
  });
  afterAll(async () => {
    await settle(); // React's last scheduled work still needs the page
    globalThis.fetch = realFetch;
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    setCurrentLang("en");
    restore();
  });

  type Node = { childNodes: Node[]; getAttribute?: (k: string) => string | null };
  const all = (n: Node): Node[] => [n, ...n.childNodes.flatMap(all)];
  const named = (box: unknown, label: string) => all(box as Node).find((n) => n.getAttribute?.("aria-label") === label);
  const click = (n: Node) => {
    const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))![1] as unknown as { onClick: (e: object) => void };
    flushSync(() => props.onClick({ currentTarget: { focus() {} } }));
  };
  const settle = () => new Promise((r) => setTimeout(r, 30));

  test("is a named button that opens the viewer on all the message's pictures; closing frees only the viewer's copies", async () => {
    const box = tinyBox();
    const root = createRoot(box);
    const infos = [picture("a.png"), picture("b.png")];
    const words = new Map([[infos[0]!.real, { title: "Before" }], [infos[1]!.real, { title: "After", explain: "One block each" }]]);
    flushSync(() => root.render(createElement(PathPreviews, { infos, words })));
    await settle();
    const button = named(box, "Enlarge After — One block each");
    expect(button).toBeDefined();
    const previews = [...alive];
    click(button!);
    await settle();
    const page = () => (globalThis as unknown as { document: { body: unknown } }).document.body;
    expect(named(page(), "Image viewer: After — One block each")).toBeDefined();
    expect(markupOf(page() as HTMLElement)).toContain("2 of 2");
    click(named(page(), "Previous image")!);
    await settle();
    expect(named(page(), "Image viewer: Before")).toBeDefined();
    expect(alive.size).toBe(previews.length + 2);
    expect(named(page(), "Open original in a new tab")).toBeUndefined();
    click(named(page(), "Close")!);
    await settle();
    expect(named(page(), "Image viewer: Before")).toBeUndefined();
    expect([...alive]).toEqual(previews);
    flushSync(() => root.unmount());
    expect(alive.size).toBe(0);
  });

  test("the button is named in Indonesian too", async () => {
    setCurrentLang("id");
    const box = tinyBox();
    const root = createRoot(box);
    flushSync(() => root.render(createElement(PathPreviews, { infos: [picture("c.png")] })));
    await settle();
    expect(named(box, "Perbesar Gambar")).toBeDefined();
    flushSync(() => root.unmount());
    setCurrentLang("en");
  });

  test("a viewer on a stored picture keeps Open original", () => {
    const html = renderToStaticMarkup(<Lightbox images={[{ key: "k", mime: "image/png", label: "x.png" }]} start={0} onClose={() => {}} embedded />);
    expect(html).toContain("Open original in a new tab");
  });
});

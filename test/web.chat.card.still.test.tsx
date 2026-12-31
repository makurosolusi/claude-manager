// The still of a sticker or a video in a Telegram conversation of the Messages card.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement as h } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { ChatMedia } from "../src/chats/chats.types.ts";
import { ChatBubble } from "../src/web/components/chats.thread.rows.tsx";
import type { BubbleActs } from "../src/web/components/people.bubble.tsx";
import type { ShownChatMessage } from "../src/web/lib/chats.store.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const WEB = "https://web.telegram.org/a/#1";
const media = (kind: ChatMedia["kind"], still?: string): ChatMedia => ({ kind, name: kind === "sticker" ? "😂" : null, size: null, seconds: null, ...(still ? { still } : {}) });
const message = (m: ChatMedia): ShownChatMessage => ({ id: "7", seq: 7, mine: false, at: Date.now(), kind: "msg", text: "", quote: null, file: null, state: null, from: null, quoteFrom: null, quoteMedia: null, forwarded: null, edited: false, media: m, event: null });

let restore = () => {};
let root: Root | null = null;
beforeAll(() => { restore = installTinyDom(); });
afterEach(() => { if (root) flushSync(() => root!.unmount()); root = null; });
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  restore();
});

const settle = async () => { for (let i = 0; i < 4; i++) await Bun.sleep(1); flushSync(() => {}); };

async function bubble(m: ChatMedia, file: (id: string) => Promise<Blob>) {
  const asked: string[] = [];
  const acts = { file: (id: string) => { asked.push(id); return file(id); } } as unknown as BubbleActs;
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(h(ChatBubble, { message: message(m), name: "Ana", tight: false, tail: true, flash: false, stop: false, acts, group: false, web: WEB, menu: false })));
  const before = markupOf(box);
  await settle();
  return { asked, before, after: markupOf(box) };
}
const picture = async () => new Blob([PNG]);

describe("a sticker", () => {
  test("with a still: its picture in a box of a known size, no line and no link", async () => {
    const { asked, before, after } = await bubble(media("sticker", "1/7"), picture);
    expect(asked).toEqual(["1/7"]);
    for (const out of [before, after]) expect(out).toContain("size-36");
    expect(before).not.toContain("<IMG");
    expect(after).toContain("<IMG");
    expect(after).toContain('src="blob:');
    expect(after).toContain('alt="Sticker 😂"');
    expect(after).not.toContain(WEB);
    expect(after).toContain("bg-transparent"); // it lies on the page, not in a bubble
  });

  test("a still that can't be loaded or is no picture: the line, without an error", async () => {
    for (const file of [async () => { throw new Error("gone away"); }, async () => new Blob(["not a picture"])]) {
      const { after } = await bubble(media("sticker", "1/7"), file);
      for (const part of ["Sticker 😂", WEB, "size-10"]) expect(after).toContain(part);
      for (const part of ["<IMG", "size-36", "gone away", "can't"]) expect(after).not.toContain(part);
      flushSync(() => root!.unmount());
      root = null;
    }
  });

  test("without a still: the line, and nothing is asked for", async () => {
    const { asked, after } = await bubble(media("sticker"), picture);
    expect(asked).toEqual([]);
    for (const part of ["Sticker 😂", WEB, "size-10"]) expect(after).toContain(part);
  });
});

describe("a video, a round video, a GIF", () => {
  test("the line with the still in a 56 px square, the square there from the start", async () => {
    for (const kind of ["video", "round", "gif"] as const) {
      const { asked, before, after } = await bubble(media(kind, "1/7"), picture);
      expect(asked).toEqual(["1/7"]);
      for (const out of [before, after]) expect(out).toContain("size-14");
      for (const part of ['src="blob:', "object-cover", "bg-black/60", WEB]) expect(after).toContain(part);
      flushSync(() => root!.unmount());
      root = null;
    }
  });

  test("can't be loaded: the icon square", async () => {
    const { after } = await bubble(media("video", "1/7"), async () => { throw new Error("gone away"); });
    expect(after).toContain("size-10");
    for (const part of ["size-14", "<IMG", "gone away"]) expect(after).not.toContain(part);
  });

  test("nothing is fetched before the row comes near", async () => {
    const had = globalThis.IntersectionObserver;
    const proto = Object.getPrototypeOf(tinyBox()) as { closest?: () => null };
    const closest = proto.closest;
    proto.closest = () => null;
    globalThis.IntersectionObserver = class { observe() {} disconnect() {} } as unknown as typeof IntersectionObserver;
    try {
      const { asked, after } = await bubble(media("video", "1/7"), picture);
      expect(asked).toEqual([]);
      expect(after).toContain("size-14");
    } finally {
      globalThis.IntersectionObserver = had;
      proto.closest = closest;
    }
  });
});

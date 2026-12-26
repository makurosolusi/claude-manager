import { afterEach, describe, expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import { SeenTile } from "../src/web/components/browser.seen.tile.tsx";
import { BrowserPanelView, type BrowserListState } from "../src/web/components/workspace.dock.browser.tsx";
import type { BrowserSession } from "../src/web/lib/browser.view.ts";
import type { BrowserFeed } from "../src/web/lib/use.browser.feed.ts";
import type { SeenView } from "../src/server/browser.seen.hub.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

type Handlers = Record<string, ((e: object) => void) | undefined>;
interface Node { nodeName: string; childNodes: Node[] }

const session = { id: "o1", url: "https://example.com/pay", title: "Shop", startedBy: "agent", owner: { callerId: "c1", agent: "manager", task: "" }, control: "agent", attention: null, createdAt: 1, lastAction: "" } as unknown as BrowserSession;
const seen: SeenView = { id: "b-seen-1", kind: "chrome-debug-port", starter: null, firstSeen: 1000 };

/** A feed that only writes down what was asked of it. */
function fakeFeed(url = "https://example.org/") {
  const sent: string[] = [];
  let stream = "live";
  const listeners: ((s: { id: string; stream: string }) => void)[] = [];
  const feed = {
    connected: true,
    subscribe: (id: string, mode: string) => void sent.push(`sub ${id} ${mode}`),
    unsubscribe: (id: string) => void sent.push(`unsub ${id}`),
    on: (kind: string, cb: (typeof listeners)[number]) => (kind === "state" && listeners.push(cb), () => {}),
    state: () => ({ tabs: [{ active: true, title: "Docs" }], url, stream }),
    ack: () => true,
  } as unknown as BrowserFeed;
  const end = () => { stream = "ended"; for (const cb of listeners) cb({ id: seen.id, stream }); };
  return { feed, sent, end };
}

/** A tiny page that also has `showModal`, `close` and `focus`, which write down what happened. */
function page() {
  const restore = installTinyDom();
  const proto = Object.getPrototypeOf(tinyBox()) as Record<string, unknown>;
  const log: string[] = [];
  // The tiny element has methods of its own (focus): they go back afterwards, for the other test files.
  const own = ["showModal", "close", "focus"].map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)] as const);
  const name = (el: { getAttribute(k: string): string | null; nodeName: string }) => el.getAttribute("aria-label") ?? el.nodeName;
  Object.assign(proto, {
    showModal(this: never) { log.push(`modal ${name(this)}`); },
    close(this: never) { log.push(`close ${name(this)}`); },
    focus(this: never) { log.push(`focus ${name(this)}`); },
  });
  const box = tinyBox();
  const root = createRoot(box);
  const all = (tag: string): Node[] => {
    const walk = (n: Node): Node[] => [...(n.nodeName === tag ? [n] : []), ...n.childNodes.flatMap(walk)];
    return walk(box as unknown as Node);
  };
  const props = (n: Node): Handlers => (Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] ?? {}) as Handlers;
  const label = (n: Node) => (n as unknown as { getAttribute(k: string): string | null }).getAttribute("aria-label");
  return {
    log,
    draw: async (node: ReactNode) => { flushSync(() => root.render(node)); await Bun.sleep(20); },
    /** Fires a handler on the element of `tag` named `named` (and carrying `attr`). */
    async fire(tag: string, named: string | null, handler: string, event: object = {}, attr?: string) {
      const el = all(tag).find((n) => (named === null || label(n) === named) && (!attr || attr in props(n)));
      if (!el) throw new Error(`no ${tag} named "${named}" in ${markupOf(box)}`);
      flushSync(() => props(el)[handler]!({ preventDefault() {}, stopPropagation() {}, ...event }));
      await Bun.sleep(20);
    },
    dialogs: () => all("DIALOG").length,
    /** Who answers a click, inside and around the large view. */
    clickHandlers: () => ["BUTTON", "DIALOG", "DIV", "P"].flatMap((tag) => all(tag).filter((n) => props(n).onClick).map((n) => ("data-zoom-picture" in props(n) ? "data-zoom-picture" : tag))),
    markup: () => markupOf(box),
    async end() {
      flushSync(() => root.unmount());
      await Bun.sleep(20);
      for (const [k, d] of own) {
        if (d) Object.defineProperty(proto, k, d);
        else delete proto[k];
      }
      restore();
    },
  };
}

let open: ReturnType<typeof page> | undefined;
afterEach(async () => { await open?.end(); open = undefined; setCurrentLang("en"); });

const panel = (feed: BrowserFeed, sessions: BrowserSession[]) => {
  const state: BrowserListState = { list: { sessions, seen: [] }, fail: null, okAt: null, seenError: null, reload: async () => {}, feed, connected: true };
  return createElement(BrowserPanelView, { state });
};
const NAME = "Enlarge example.com";

describe("a browser's picture, large", () => {
  async function drawn() {
    const p = (open = page());
    const f = fakeFeed();
    await p.draw(panel(f.feed, [session]));
    return { p, ...f };
  }

  /** A click on the picture area of the large view. */
  const onPicture = (p: ReturnType<typeof page>, detail = 1) => p.fire("DIV", null, "onClick", { detail }, "data-zoom-picture");

  test("one mouse click opens it at the full rate", async () => {
    const { p, sent } = await drawn();
    expect(p.markup()).toContain('title="Click to enlarge"');
    await p.fire("BUTTON", NAME, "onClick", { detail: 1 });
    expect(p.dialogs()).toBe(1);
    expect(p.log).toEqual(["modal Shop", "focus Close"]);
    expect(p.markup()).toContain('href="#/browser?session=o1"');
    expect(p.markup()).toContain("data-full-picture");
    expect(sent).toEqual(["sub o1 thumb", "sub o1 stage"]);
  });

  test("the keyboard opens it", async () => {
    const { p } = await drawn();
    await p.fire("BUTTON", NAME, "onClick", { detail: 0 });
    expect(p.dialogs()).toBe(1);
  });

  test("Esc, × and one click on the picture close it, give focus back and lower the rate without stopping the stream", async () => {
    const { p, sent } = await drawn();
    const ways = [
      () => p.fire("DIALOG", null, "onKeyDown", { key: "Escape" }),
      () => p.fire("DIALOG", null, "onCancel"),
      () => p.fire("BUTTON", "Close", "onClick"),
      () => onPicture(p),
    ];
    for (const close of ways) {
      await p.fire("BUTTON", NAME, "onClick", { detail: 1 });
      p.log.length = 0;
      sent.length = 0;
      await close();
      expect(p.dialogs()).toBe(0);
      expect(p.log).toEqual(["close Shop", `focus ${NAME}`]);
      expect(sent).toEqual(["sub o1 thumb"]);
    }
  });

  test("a double-click or double-tap leaves it open, and one that closed it does not open it again", async () => {
    const { p } = await drawn();
    await p.fire("BUTTON", NAME, "onClick", { detail: 1 });
    await onPicture(p, 2);
    expect(p.dialogs()).toBe(1);
    await onPicture(p);
    await p.fire("BUTTON", NAME, "onClick", { detail: 2 });
    expect(p.dialogs()).toBe(0);
  });

  test("only the picture closes on a click: the dialog, its header and title do not", async () => {
    const { p } = await drawn();
    await p.fire("BUTTON", NAME, "onClick", { detail: 1 });
    expect(p.clickHandlers()).toEqual(["BUTTON", "BUTTON", "data-zoom-picture"]); // the small picture, ×, the large picture
    expect(p.dialogs()).toBe(1);
  });

  test("it closes by itself when the browser is closed, and the stream stops", async () => {
    const { p, feed, sent } = await drawn();
    await p.fire("BUTTON", NAME, "onClick", { detail: 1 });
    await p.draw(panel(feed, []));
    expect(p.dialogs()).toBe(0);
    expect(sent.at(-1)).toBe("unsub o1");
  });

  test("a blank page with no picture yet still opens, with the same placeholder", async () => {
    const p = (open = page());
    await p.draw(panel(fakeFeed().feed, [{ ...session, url: "", title: "" }]));
    await p.fire("BUTTON", "Enlarge the page", "onClick", { detail: 1 });
    expect(p.dialogs()).toBe(1);
    expect(p.markup().split(">Blank</>").length).toBe(3); // the small picture and the large one
  });

  test("a detected browser on the Browser page: full rate while large, closed when its view ends", async () => {
    const p = (open = page());
    const f = fakeFeed();
    await p.draw(createElement(SeenTile, { seen, feed: f.feed, connected: true, now: 61_000 }));
    await p.fire("BUTTON", "Enlarge example.org", "onClick", { detail: 1 });
    expect(p.dialogs()).toBe(1);
    expect(p.markup()).not.toContain("#/browser?session=");
    expect(f.sent).not.toContain("unsub b-seen-1");
    expect(f.sent.at(-1)).toBe("sub b-seen-1 stage");
    flushSync(f.end);
    await Bun.sleep(20);
    expect(p.dialogs()).toBe(0);
  });

  test("Indonesian words", async () => {
    setCurrentLang("id");
    const p = (open = page());
    await p.draw(panel(fakeFeed().feed, [session]));
    expect(p.markup()).toContain('title="Klik untuk memperbesar"');
    await p.fire("BUTTON", "Perbesar example.com", "onClick", { detail: 1 });
    expect(p.markup()).toContain('aria-label="Tutup"');
    expect(p.markup()).toContain(">Tonton</>");
  });
});

// T-1932 (docs/plans/discuss-again.md): "Discuss again" on the page. The route is mocked with `Matter`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { piecesOf, type Matter } from "../src/tasks/matter.line.ts";
import { replyBlock, splitReply, type ReplyRef } from "../src/tasks/reply.line.ts";
import { AgainButton, SentMatter } from "../src/web/components/matter.again.tsx";
import { MatterList } from "../src/web/components/matter.list.tsx";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { SentText } from "../src/web/components/pointing.chip.tsx";
import { ReplyButton, ReplyStrip } from "../src/web/components/workspace.reply.to.tsx";
import { askAgain, discussRow, startMatter, toggle } from "../src/web/lib/chat.matter.ts";
import { dropCarried, getReply, sendWithReply, setReply, takeReply } from "../src/web/lib/chat.reply.ts";
import { loadSession, resetSession } from "../src/web/lib/api.write.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { useWorkspaceSend } from "../src/web/lib/workspace.send.ts";
import { getFocusPick, setFocusPick } from "../src/web/lib/companion.focus.ts";
import { dayOf, resetRequests, takePage } from "../src/web/lib/requests.store.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

const stored = new Map<string, string>();
const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const realLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
const realFetch = globalThis.fetch;
const realWarn = console.warn;
beforeAll(async () => {
  closeManagersSocket(); // an earlier file's static render leaves it retrying, and its timer would throw inside a test here
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, writable: true,
    value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) },
  });
});
afterAll(() => { closeManagersSocket(); if (realStorage) Object.defineProperty(globalThis, "localStorage", realStorage); else delete (globalThis as { localStorage?: Storage }).localStorage; });
beforeEach(() => { setReply("c1", null); console.warn = () => {}; });
afterEach(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  setFocusPick(null); setCurrentLang("en"); resetRequests(); resetSession();
  if (realLocation) Object.defineProperty(globalThis, "location", realLocation); else delete (globalThis as { location?: Location }).location;
});

const ORDER = "Please add a button that brings the whole matter back.\n\nIt must work on my phone.\n\nKeep the words I typed.\n\nDo it in both languages.";
const LONG_NAME = "Bring the whole matter back with one press, on every message and on every row of My requests, phones included";
const matter: Matter = {
  task: 7, name: LONG_NAME, state: "checking", left: 1,
  pieces: [
    { id: "u1", mine: true, at: "2026-12-25T14:03:00", kind: "order", text: ORDER },
    { id: "u2", mine: true, at: "2026-12-25T15:10:00", kind: "said", text: "Also on My requests." },
    { id: "u3", mine: true, at: "2026-12-25T15:12:00", kind: "said", text: "" },
    { id: "m1", mine: false, at: "2026-12-26T09:20:00", kind: "answer", text: "Both are built and tested.", cut: true },
  ],
};
const to: ReplyRef = { id: "m1", mine: false, at: "2026-12-26T09:20:00", text: "Both are built and tested." };
const emptyBox = () => "";

/** Answers the matter route with `body`, or `status`, after `hold` resolves; records the addresses asked. */
function serve({ body = matter, status = 200, hold = Promise.resolve() as Promise<unknown> } = {}): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    if (url === "/api/session") return Response.json({ write: true });
    asked.push(url);
    await hold;
    return status === 200 ? Response.json(body) : Response.json({ error: "boom" }, { status });
  }) as unknown as typeof fetch;
  return asked;
}

async function ready(body: Matter = matter) {
  serve({ body });
  await startMatter("c1", to, { message: "m1" });
}

const strip = () => renderToStaticMarkup(<ReplyStrip chat="c1" name="rabbit" />);
const send = async (text: string, ok = true) => {
  let sent = "";
  await sendWithReply("c1", text, async (t) => { sent = t; return ok; }, emptyBox);
  return sent;
};

async function drawn(node: React.ReactNode, act: (box: HTMLElement) => void | Promise<void>) {
  const restoreDom = installTinyDom();
  const box = tinyBox();
  const root = createRoot(box);
  try {
    flushSync(() => root.render(node));
    await Bun.sleep(10); // effects and the lazy list
    await act(box);
  } finally {
    flushSync(() => root.unmount());
    await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
    restoreDom();
  }
}

describe("the press", () => {
  test("shows the strip at once, reads the matter and asks nothing", async () => {
    const asked = serve();
    let focused = 0;
    setFocusPick({ ref: "task:T-7", role: "task", label: "x", route: "#/", from: "alt" });
    await drawn(<AgainButton chat="c1" to={to} className="" focus={() => focused++} />, async (box) => {
      press(box, "Discuss again: Both are built and tested.");
      expect(getReply("c1")!.matter).toBe("reading");
      expect(focused).toBe(1);
      expect(getFocusPick()).toBeNull();
      await Bun.sleep(5);
    });
    expect(asked).toEqual(["/api/managers/c1/matter?message=m1"]);
    const html = strip();
    expect(html).toContain(LONG_NAME);
    expect(html).toContain("your order, 2 follow-ups, last answer");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="Never mind"');
    setCurrentLang("id");
    expect(strip()).toContain("perintah Anda, 2 susulan, jawaban terakhir");
    expect(strip()).toContain("Membahas ulang");
  });

  test("a message has the button beside Reply, where it can be replied to", () => {
    const html = renderToStaticMarkup(<ReplyButton chat="c1" message={{ id: "m1", text: "Done." }} mine={false} />);
    expect(html).toContain('aria-label="Reply to: Done."');
    expect(html).toContain('aria-label="Discuss again: Done."');
    expect(html).toContain("[@media(hover:none)]:size-11");
    expect(renderToStaticMarkup(<ReplyButton chat="c1" message={{ id: "not an id", text: "Done." }} mine={false} />)).toBe("");
  });

  test("a request without a name is known by the message's words", async () => {
    await ready({ ...matter, name: null });
    expect(strip()).toContain('aria-label="Discussing again Both are built and tested."');
  });

  test("a talk has one name in the strip and on the sent line: its first words, whole, cut by CSS", async () => {
    const first = `${"a long first question about the build ".repeat(3)}END`;
    const talk: Matter = { task: null, name: null, state: null, left: 0, pieces: [{ ...matter.pieces[2]! }, { ...matter.pieces[0]!, text: first }, matter.pieces[3]!] };
    await ready(talk);
    expect(strip()).toContain(`aria-label="Discussing again ${first}"`);
    const sent = await send("make it smaller");
    const line = renderToStaticMarkup(<SentMatter reply={splitReply(sent).reply!} />);
    expect(line).toContain(`truncate">Discussing again: ${first}</span>`);
  });

  test("a request the page knows has one name before and after sending: its topic's", async () => {
    const topics = [{ id: 7, name: "Short label", hue: 0 as const, steps: [], runs: [] }];
    await ready();
    expect(renderToStaticMarkup(<ReplyStrip chat="c1" name="rabbit" topics={topics} />)).toContain('aria-label="Discussing again Short label"');
    const sent = await send("make it smaller");
    expect(renderToStaticMarkup(<SentMatter reply={splitReply(sent).reply!} topic={topics[0]} />)).toContain('truncate">Discussing again: Short label</span>');
  });

  test("a piece has its buttons beside who said it, and the list leaves room for the box on a phone", () => {
    const long = { ...matter.pieces[0]!, text: "word ".repeat(60) };
    globalThis.location = { hash: "#/workspace?chat=c1" } as Location;
    const html = renderToStaticMarkup(<MatterList pieces={[long, matter.pieces[1]!]} left={0} onToggle={() => {}} />);
    const head = html.slice(html.indexOf("data-head"), html.indexOf("line-clamp-3"));
    expect(head).toContain(">You</span>");
    expect(head).toContain('aria-label="Go to that message:');
    expect(head).toContain('aria-label="Take out:');
    expect(head).not.toContain("Show more");
    expect(html.indexOf("Show more")).toBeGreaterThan(html.indexOf("line-clamp-3"));
    expect(html).toContain("max-h-[40vh]");
    expect(html).toContain("max-sm:max-h-[26dvh]");
    expect(renderToStaticMarkup(<MatterList pieces={[matter.pieces[1]!]} left={0} />)).not.toContain("Show more");
  });

  test("a piece shows its pictures under its words, each openable and numbered", () => {
    const images = ["a", "b"].map((c, idx) => ({ key: c.repeat(64), mime: "image/png", idx }));
    const html = renderToStaticMarkup(<MatterList pieces={[{ ...matter.pieces[0]!, images }, { ...matter.pieces[2]!, images: [images[0]!] }]} left={0} />);
    expect(html.indexOf(`/${"a".repeat(64)}`)).toBeGreaterThan(html.indexOf("Keep the words I typed."));
    expect(html).toContain('aria-label="Open Image 2"');
    expect(html).toContain('aria-label="2 images"');
    expect(html).toContain('aria-label="1 image"');
    expect(html).not.toContain("No words");
  });

  test("the strip unfolds the list, and a piece can be taken out and put back", async () => {
    await ready();
    await drawn(<ReplyStrip chat="c1" name="rabbit" />, async (box) => {
      press(box, `Discussing again: ${LONG_NAME}your order, 2 follow-ups, last answer`);
      await Bun.sleep(30);
      const html = () => markupOf(box);
      expect(html()).toContain("Keep the words I typed.");
      expect(html()).toContain("No words (a picture or file)");
      expect(html()).toContain("(shortened)");
      expect(html()).toContain("1 older message left out");
      // At every width it lies above the strip, so the box under it stays where it was.
      expect(html()).toContain("relative mb-1.5");
      const list = /class="([^"]*overflow-y-auto[^"]*)"/.exec(html())![1]!.split(" ");
      for (const c of ["absolute", "inset-x-0", "bottom-full", "max-h-[45dvh]", "overflow-y-auto", "border", "bg-background", "shadow-lg"]) expect(list).toContain(c);
      expect(list).not.toContain("max-h-[40vh]");
      flushSync(() => press(box, "Take out: Also on My requests."));
      expect(html()).toContain("your order, 1 follow-up, last answer");
      flushSync(() => press(box, "Put back: Also on My requests."));
      expect(html()).toContain("your order, 2 follow-ups, last answer");
    });
  });
});

describe("the open list", () => {
  const OPENER = `Discussing again: ${LONG_NAME}your order, 2 follow-ups, last answer`;
  const TALL = 500;
  type Away = (e: { target: unknown }) => void;

  /** Draws `node` on a page whose elements are `TALL` inside and that records who listens for a press. */
  async function watched(node: React.ReactNode, act: (box: HTMLElement, away: Set<Away>) => void | Promise<void>) {
    await drawn(<></>, async () => {
      const page = document as unknown as Record<"createElement" | "addEventListener" | "removeEventListener", (...a: any[]) => any>;
      const real = { createElement: page.createElement, addEventListener: page.addEventListener, removeEventListener: page.removeEventListener };
      const away = new Set<Away>();
      page.createElement = (name: string) => Object.assign(real.createElement(name), { scrollHeight: TALL });
      page.addEventListener = (type: string, fn: Away) => { if (type === "pointerdown") away.add(fn); };
      page.removeEventListener = (type: string, fn: Away) => { if (type === "pointerdown") away.delete(fn); };
      const box = tinyBox();
      const root = createRoot(box);
      try {
        flushSync(() => root.render(node));
        await Bun.sleep(10);
        await act(box, away);
      } finally {
        flushSync(() => root.unmount());
        Object.assign(page, real);
      }
    });
  }
  const open = async (box: HTMLElement, name = OPENER) => { flushSync(() => press(box, name)); await Bun.sleep(30); };
  type Drawn = { scrollTop: number; childNodes: Drawn[]; getAttribute?: (k: string) => string | null };
  const listIn = (n: Drawn): Drawn | undefined => (n.getAttribute?.("class")?.includes("overflow-y-auto") ? n : n.childNodes.map(listIn).find(Boolean));
  const isOpen = (box: HTMLElement) => !!listIn(box as unknown as Drawn);

  test("opens at its newest message, and a press away closes only it", async () => {
    await ready();
    await watched(<ReplyStrip chat="c1" name="rabbit" />, async (box, away) => {
      expect(away.size).toBe(0);
      await open(box);
      expect(listIn(box as unknown as Drawn)!.scrollTop).toBe(TALL);
      const fire = async (target: unknown) => { flushSync(() => away.forEach((fn) => fn({ target }))); await Bun.sleep(10); };
      await fire(listIn(box as unknown as Drawn)); // "Take out" and all else in the list
      await fire({ closest: (s: string) => (s === "[data-full-picture]" ? {} : null) }); // the picture viewer
      expect(isOpen(box)).toBe(true);
      await fire({ closest: () => null });
      expect(isOpen(box)).toBe(false);
      expect(away.size).toBe(0);
      expect(getReply("c1")!.id).toBe("m1");
    });
  });

  test("Escape closes the list first, and the strip on the next one", async () => {
    await ready();
    await watched(<ReplyStrip chat="c1" name="rabbit" />, async (box) => {
      await open(box);
      const escape = () => {
        const group = box.firstChild as unknown as Record<string, unknown>;
        const props = group[Object.keys(group).find((k) => k.startsWith("__reactProps$"))!] as { onKeyDown: (e: object) => void };
        flushSync(() => props.onKeyDown({ key: "Escape", target: {}, currentTarget: { contains: () => true }, preventDefault() {}, stopPropagation() {} }));
      };
      escape();
      expect(isOpen(box)).toBe(false);
      expect(getReply("c1")).not.toBeNull();
      escape();
      expect(getReply("c1")).toBeNull();
    });
  });

  test("going to a message closes the floating list, keeps the strip and then jumps", async () => {
    await ready();
    const jumped: string[] = [];
    const real = Object.getOwnPropertyDescriptor(globalThis, "history");
    Object.defineProperty(globalThis, "history", { configurable: true, value: { state: null, replaceState: (_: unknown, __: string, url: string) => void jumped.push(url) } });
    try {
      await watched(<ReplyStrip chat="c1" name="rabbit" />, async (box) => {
        window.location.hash = "#/workspace?chat=c1"; // only a chat page has the jump button
        await open(box);
        flushSync(() => press(box, "Go to that message: Also on My requests."));
        expect(isOpen(box)).toBe(false);
        expect(jumped).toEqual([expect.stringContaining("locate=msg%3Au2")]);
        expect(getReply("c1")!.id).toBe("m1");
        window.location.hash = ""; // the tiny page is shared with the tests that follow
      });
    } finally {
      if (real) Object.defineProperty(globalThis, "history", real); else delete (globalThis as { history?: History }).history;
    }
  });

  test("in a sent bubble it stays in the flow, unscrolled, and a press away leaves it", async () => {
    await ready();
    const sent = await send("make it smaller");
    const topic = { id: 7, name: "Discuss again", hue: 0 as const, steps: [], runs: [] };
    await watched(<SentMatter reply={splitReply(sent).reply!} topic={topic} />, async (box, away) => {
      await open(box, "Discussing again: Discuss again· 4 messages");
      expect(listIn(box as unknown as Drawn)!.scrollTop).toBe(0);
      expect(markupOf(box)).not.toContain("bottom-full");
      expect(markupOf(box)).not.toContain("tabindex");
      expect(away.size).toBe(0);
    });
  });

  test("a piece's head is one line with a short date; the full one is in the title", () => {
    const year = new Date().getFullYear();
    const at = (y: number) => [{ ...matter.pieces[3]!, at: `${y}-12-26T04:59:00` }];
    setCurrentLang("id");
    const now = renderToStaticMarkup(<MatterList pieces={at(year)} left={0} onToggle={() => {}} />);
    expect(now).toContain(">26 Des, 04:59</span>");
    expect(now).toMatch(new RegExp(`title="[^"]*26 Desember ${year}[^"]*04:59"`));
    expect(now).toContain("whitespace-nowrap");
    expect(now).not.toContain("flex-wrap items-center gap-x-1.5");
    expect(renderToStaticMarkup(<MatterList pieces={at(year - 1)} left={0} />)).toContain(`>26 Des ${year - 1}, 04:59</span>`);
  });
});

describe("Escape", () => {
  test("from the picture viewer leaves the strip; on the strip itself it drops it", async () => {
    await ready();
    await drawn(<ReplyStrip chat="c1" name="rabbit" />, (box) => {
      const group = box.firstChild as unknown as Record<string, unknown>;
      const props = group[Object.keys(group).find((k) => k.startsWith("__reactProps$"))!] as { onKeyDown: (e: object) => void };
      // A portal's node is not inside the strip on the page, though its key reaches the strip's handler.
      const escape = (inside: boolean) => flushSync(() => props.onKeyDown({ key: "Escape", target: {}, currentTarget: { contains: () => inside }, preventDefault() {}, stopPropagation() {} }));
      escape(false);
      expect(getReply("c1")).not.toBeNull();
      escape(true);
      expect(getReply("c1")).toBeNull();
    });
  });
});

describe("what is sent", () => {
  test("the pieces he kept, with a header that counts them", async () => {
    await ready({ ...matter, left: 0, pieces: matter.pieces.slice(0, 3) });
    toggle("c1", "u2");
    const sent = await send("make it smaller");
    expect(sent).toStartWith("[Discussing again T-7 (checking): 2 messages]\n");
    const { reply, text } = splitReply(sent);
    expect(piecesOf(reply!.quote).map((p) => p.id)).toEqual(["u1", "u3"]);
    expect(text).toBe("make it smaller");
    expect(getReply("c1")).toBeNull();
  });

  test("the last piece cannot be taken out: it has no button and no rule text", async () => {
    await ready();
    for (const id of ["u1", "u2", "u3", "m1"]) toggle("c1", id);
    const kept = getReply("c1")!.matter as { out: string[] };
    expect(kept.out).toEqual(["u1", "u2", "u3"]);
    const html = renderToStaticMarkup(<MatterList pieces={matter.pieces} left={0} out={kept.out} onToggle={() => {}} />);
    expect(html).not.toContain("Take out");
    expect(html).not.toContain("last message stays");
    expect(html.match(/>Put back</g)).toHaveLength(3);
  });

  test("a send that fails brings the same strip back, with the same pieces out", async () => {
    await ready();
    toggle("c1", "u2");
    const before = getReply("c1");
    const first = await send("make it smaller", false);
    expect(getReply("c1")).toEqual(before);
    dropCarried("c1", first);
    expect(getReply("c1")).toBeNull();
  });

  test("a message taken back keeps its matter", async () => {
    await ready();
    const sent = await send("make it smaller");
    expect(takeReply("c1", sent, "")).toBe("make it smaller");
    expect(await send("again")).toStartWith(sent.slice(0, sent.indexOf("\n\nmake it smaller")));
  });

  test("a command goes without the block and the matter stays", async () => {
    await ready();
    expect(await send("/compact")).toBe("/compact");
    expect(typeof getReply("c1")!.matter).toBe("object");
  });

  test("a route that fails or times out leaves a plain reply, and the strip says so", async () => {
    for (const fail of [() => void serve({ status: 500 }), () => { globalThis.fetch = (async () => { throw new DOMException("The operation timed out.", "TimeoutError"); }) as unknown as typeof fetch; }]) {
      fail();
      await startMatter("c1", to, { message: "m1" });
      expect(getReply("c1")!.matter).toBe("failed");
      expect(strip()).toContain("Could not read the rest; only this message goes along");
      expect(await send("make it smaller")).toBe(`${replyBlock(to)}make it smaller`);
    }
  });

  test("an answer with nothing in it counts as failed", async () => {
    await ready({ ...matter, pieces: [] });
    expect(getReply("c1")!.matter).toBe("failed");
  });
});

describe("while it is read", () => {
  const later = () => { let go!: () => void; const hold = new Promise<void>((r) => (go = r)); return { hold, go }; };

  test("a send waits for it, and what is sent after waits its turn", async () => {
    const { hold, go } = later();
    serve({ hold });
    const read = startMatter("c1", to, { message: "m1" });
    expect(strip()).toContain("Reading the whole matter…");
    expect(strip()).toContain('data-act="read"');
    const sent: string[] = [];
    const collect = async (t: string) => { sent.push(t); return true; };
    const first = sendWithReply("c1", "first", collect, emptyBox);
    const second = sendWithReply("c1", "second", collect, emptyBox);
    await Bun.sleep(5);
    expect(sent).toEqual([]);
    go();
    await Promise.all([read, first, second]);
    expect(sent[0]).toStartWith("[Discussing again T-7 (checking): 4 messages, 1 left out]");
    expect(sent[0]).toEndWith("\n\nfirst");
    expect(sent[1]).toBe("second");
    expect(getReply("c1")).toBeNull();
  });

  test("his held words are shown until they go, each once", async () => {
    const { hold, go } = later();
    serve({ hold });
    const read = startMatter("c1", to, { message: "m1" });
    const shown: string[] = [];
    let out!: ReturnType<typeof useWorkspaceSend>;
    const Probe = () => { out = useWorkspaceSend("c1"); return null; };
    await drawn(<Probe />, async () => {
      const press = (text: string) => sendWithReply("c1", text, async () => { shown.push(`sent ${text}`); return true; }, emptyBox, () => out.hold(text));
      const done = [press("first"), press("second")];
      await Bun.sleep(10);
      expect(out.pending.map((p) => [p.text, p.error])).toEqual([["first", undefined], ["second", undefined]]);
      go();
      await Promise.all([read, ...done]);
      await Bun.sleep(10);
      expect(out.pending).toEqual([]);
    });
    expect(shown).toEqual(["sent first", "sent second"]);
  });

  test("after 5 s it goes as a plain reply and the late answer changes nothing", async () => {
    const { hold, go } = later();
    serve({ hold });
    const read = startMatter("c1", to, { message: "m1" });
    expect(await send("make it smaller")).toBe(`${replyBlock(to)}make it smaller`);
    go();
    await read;
    expect(getReply("c1")).toBeNull();
  }, 10_000);

  test("Escape or the cross drops it: his words go alone and no late answer brings it back", async () => {
    const { hold, go } = later();
    serve({ hold });
    const read = startMatter("c1", to, { message: "m1" });
    const sent = send("typed words");
    await drawn(<ReplyStrip chat="c1" name="rabbit" />, (box) => press(box, "Never mind"));
    expect(await sent).toBe("typed words");
    go();
    await read;
    expect(getReply("c1")).toBeNull();
  });

  test("Reply replaces a pending matter, and the other way round", async () => {
    const { hold, go } = later();
    serve({ hold });
    const read = startMatter("c1", to, { message: "m1" });
    const reply: ReplyRef = { ...to, id: "u9", mine: true };
    setReply("c1", reply);
    go();
    await read;
    expect(getReply("c1")).toEqual(reply);
    await ready();
    expect(getReply("c1")!.id).toBe("m1");
    expect(typeof getReply("c1")!.matter).toBe("object");
  });

  test("a page reloaded while reading has a plain reply", () => {
    // Chat ids of this file alone: a chat once read stays in memory for the files that follow.
    stored.set("cm.reply.matter-reading", JSON.stringify({ ...to, matter: "reading" }));
    expect(getReply("matter-reading")).toEqual(to);
    stored.set("cm.reply.matter-failed", JSON.stringify({ ...to, matter: "failed" }));
    expect(getReply("matter-failed")).toEqual({ ...to, matter: "failed" });
  });
});

describe("a saved entry with a broken piece", () => {
  const good = matter.pieces[0]!;
  const broken = [{ ...good, id: "u 2" }, { ...good, id: "u3", text: undefined }, { ...good, id: "u4", kind: undefined }, null];
  const saved = (chat: string, pieces: unknown[], out: unknown[] = []) => stored.set(`cm.reply.${chat}`, JSON.stringify({ ...to, matter: { ...matter, pieces, out } }));
  const sendIn = async (chat: string) => {
    let sent = "";
    await sendWithReply(chat, "go on", async (t) => { sent = t; return true; }, emptyBox);
    return sent;
  };

  test("keeps the good pieces", async () => {
    saved("broken-some", [good, ...broken], [7, null]);
    const sent = await sendIn("broken-some");
    expect(sent).toStartWith("[Discussing again T-7 (checking): 1 message, 1 left out]");
    expect(sent).toEndWith("\n\ngo on");
  });

  test("with none left it is a plain reply", async () => {
    saved("broken-all", broken);
    expect(await sendIn("broken-all")).toBe(`${replyBlock(to)}go on`);
    saved("broken-rest-out", [good, ...broken], [good.id]);
    expect(await sendIn("broken-rest-out")).toBe(`${replyBlock(to)}go on`);
    stored.set("cm.reply.broken-id", JSON.stringify({ ...to, id: "m 1" }));
    expect(await sendIn("broken-id")).toBe("go on");
  });
});

describe("the sent bubble", () => {
  const sent = async () => { await ready(); return send("make it smaller"); };

  test("one quiet line, and a press opens the same list to read only", async () => {
    const message = await sent();
    const html = renderToStaticMarkup(<SentText text={message}>{(t) => <b>{t}</b>}</SentText>);
    expect(html).toContain("<b>make it smaller</b>");
    expect(html).toContain("Discussing again: Please add a button");
    expect(html).toContain("· 4 messages");
    expect(html).not.toContain("Also on My requests."); // closed: only the name, from the first piece
    const topic = { id: 7, name: "Discuss again", hue: 0 as const, steps: [], runs: [] };
    await drawn(<SentMatter reply={splitReply(message).reply!} topic={topic} />, async (box) => {
      press(box, "Discussing again: Discuss again· 4 messages");
      await Bun.sleep(30);
      expect(markupOf(box)).toContain("Also on My requests.");
      expect(markupOf(box)).not.toContain("Take out");
    });
  });
});

describe("on My requests", () => {
  const row: RequestRow = {
    key: "T:7", id: 7, managerId: "c1", chatOpen: true, title: "Add login", label: null, state: "working", status: "in_progress",
    askedAt: Date.now(), updatedAt: Date.now(), closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null,
  };
  const view = (readOnly: boolean) => {
    takePage("/p", { days: [{ day: dayOf(Date.now()), rows: [row], talks: [] }], next: null }, dayOf(Date.now()));
    return renderToStaticMarkup(<RequestsView project="/p" hidePaths readOnly={readOnly} onAsk={() => {}} />);
  };

  test("a row has the button, a read-only view has neither it nor a strip", async () => {
    globalThis.location = { hash: "#/" } as Location;
    expect(view(false)).toContain('aria-label="Discuss again: Add login"');
    expect(view(true)).not.toContain("Discuss again");
    setReply("c1", { ...to, matter: "failed" });
    globalThis.fetch = (async () => Response.json({ write: false })) as unknown as typeof fetch;
    await loadSession();
    expect(strip()).toBe("");
  });

  test("the button says its words beside Ask, in both languages, and the two wrap on a narrow row", () => {
    globalThis.location = { hash: "#/" } as Location;
    const html = view(false);
    expect(html).toMatch(/aria-label="Discuss again: Add login"[^>]*><svg.*?<\/svg>Discuss again<\/button><\/span>/);
    expect(html).toContain('<span class="flex min-w-0 flex-wrap items-center gap-1.5 max-sm:gap-5 pointer-coarse:gap-5">');
    setCurrentLang("id");
    expect(view(false)).toContain("</svg>Bahas ulang</button>");
  });

  test("the press opens the chat with the request in the strip", async () => {
    const asked = serve();
    let opened = 0;
    await drawn(<ReplyStrip chat="c1" name="rabbit" />, async (box) => {
      discussRow(7, "Add login", () => opened++);
      await Bun.sleep(30);
      expect(markupOf(box)).toContain("your order, 2 follow-ups, last answer");
    });
    expect(opened).toBe(1);
    expect(asked).toEqual(["/api/managers/c1/matter?task=7"]);
    expect(getReply("c1")).toMatchObject({ id: "T-7", task: 7 });
  });

  test("the chat he is leaving does not take it; with no answer the title goes along", async () => {
    serve({ status: 500 });
    await drawn(<ReplyStrip chat="other" name="rabbit" />, async () => {
      globalThis.location = { hash: "#/workspace?chat=c1" } as Location;
      window.location.hash = "#/workspace?chat=c1";
      askAgain({ task: 7, title: "Add login" });
      await Bun.sleep(30);
    });
    expect(getReply("other")).toBeNull();
    await drawn(<ReplyStrip chat="c1" name="rabbit" />, async () => { await Bun.sleep(30); });
    expect(await send("how far is it?")).toBe("[Replying to my message (T-7) about T-7]\n> Add login\n\nhow far is it?");
  });
});

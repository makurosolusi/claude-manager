import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DialogView, dialogStale } from "../src/web/components/browser.dialog.tsx";
import { TabStripView } from "../src/web/components/browser.tabs.tsx";
import { COPY_FAILED, writeClip } from "../src/web/lib/browser.clip.ts";
import { isCopyKey, keyEvent, wheelDeltas } from "../src/web/lib/browser.keys.ts";
import { pasteInput, wheelInput, type BrowserDialogOpen, type BrowserTab } from "../src/web/lib/browser.view.ts";
import { COPY_WAIT_MS, BrowserFeed } from "../src/web/lib/use.browser.feed.ts";
import { ResizeSender } from "../src/web/lib/use.browser.canvas.ts";

class Sock {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() {}
  push(m: object) { this.onmessage?.({ data: JSON.stringify(m) }); }
}

async function readyFeed() {
  const sock = new Sock();
  const feed = new BrowserFeed({ url: "ws://test/ws", createSocket: () => sock as never, getToken: async () => "tok" });
  await Promise.resolve();
  sock.onopen?.({});
  sock.push({ type: "ready" });
  sock.sent.length = 0;
  return { sock, feed };
}

const noop = () => {};
const tabs: BrowserTab[] = [
  { id: "t1", title: "Home", url: "https://a.test/", active: true },
  { id: "t2", title: "", url: "https://b.test/x", active: false },
];

describe("tab strip", () => {
  const view = (enabled: boolean) => renderToStaticMarkup(<TabStripView tabs={tabs} enabled={enabled} onSwitch={noop} onClose={noop} onNew={noop} />);

  test("renders a tab per entry, marks the active one, falls back to the url", () => {
    const html = view(true);
    expect(html).toContain("Home");
    expect(html).toContain("https://b.test/x");
    expect(html.match(/aria-selected="true"/g)?.length).toBe(1);
    expect(html).toContain('aria-label="New tab"');
    expect(html).not.toContain('disabled=""');
  });

  test("without control the tabs are labels: no close buttons and no New tab", () => {
    const html = view(false);
    expect(html.match(/disabled=""/g)?.length).toBe(2); // the two tab labels only
    expect(html).toContain("Home");
    expect(html).not.toContain("Close tab");
    expect(html).not.toContain('aria-label="New tab"');
  });

  test("the strip follows the theme, and only the black stage asks for white", () => {
    const themed = view(true);
    expect(themed).toContain("text-foreground");
    expect(themed).not.toContain("text-white");
    expect(themed).not.toContain("border-white");
    const dark = renderToStaticMarkup(<TabStripView tabs={tabs} enabled onSwitch={noop} onClose={noop} onNew={noop} onDark />);
    expect(dark).toContain("text-white");
  });

  test("switch, new and close go out as exact btab messages", async () => {
    const { sock, feed } = await readyFeed();
    feed.tab("b1", "switch", "t2");
    feed.tab("b1", "new");
    feed.tab("b1", "close", "t1");
    expect(sock.sent).toEqual([
      { type: "btab", id: "b1", action: "switch", tab: "t2" },
      { type: "btab", id: "b1", action: "new" },
      { type: "btab", id: "b1", action: "close", tab: "t1" },
    ]);
    feed.close();
  });
});

describe("page dialog", () => {
  const open = (o: Partial<BrowserDialogOpen> = {}): BrowserDialogOpen => ({ id: "b1", kind: "confirm", message: "Sure?", ...o });
  const view = (d: BrowserDialogOpen, enabled = true, text = "") => renderToStaticMarkup(<DialogView dialog={d} text={text} enabled={enabled} onText={noop} onAnswer={noop} />);

  test("the message is plain text, never HTML", () => {
    const html = view(open({ message: "<img src=x onerror=alert(1)>" }));
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
  });

  test("confirm has OK and Cancel, alert only OK, prompt a field with its default", () => {
    expect(view(open())).toContain("Cancel");
    expect(view(open({ kind: "alert" }))).not.toContain("Cancel");
    const p = view(open({ kind: "prompt", prompt: "Budi" }), true, "Budi");
    expect(p).toContain('value="Budi"');
    expect(view(open())).not.toContain("<input");
  });

  test("without control the answers are disabled", () => {
    expect(view(open(), false)).toContain("Take over to answer.");
    expect(view(open(), false).match(/disabled=""/g)?.length).toBe(2);
  });

  test("answers and the close message go over the wire", async () => {
    const { sock, feed } = await readyFeed();
    const seen: unknown[] = [];
    feed.on("dialog", (d) => seen.push(d));
    sock.push({ type: "bdialog", id: "b1", kind: "prompt", message: "Name?", prompt: "x" });
    sock.push({ type: "bdialog", id: "b1", closed: true });
    expect(seen).toEqual([{ type: "bdialog", id: "b1", kind: "prompt", message: "Name?", prompt: "x" }, { type: "bdialog", id: "b1", closed: true }]);
    feed.dialog("b1", true, "Budi");
    feed.dialog("b1", false);
    expect(sock.sent).toEqual([{ type: "bdialog", id: "b1", accept: true, text: "Budi" }, { type: "bdialog", id: "b1", accept: false }]);
    feed.close();
  });
});

describe("dialog errors and stale dialogs", () => {
  const d: BrowserDialogOpen = { id: "b1", kind: "prompt", message: "Name?" };
  const html = (error: string | null) => renderToStaticMarkup(<DialogView dialog={d} text="-x" enabled onText={noop} onAnswer={noop} error={error} />);

  test("a failed answer shows under the field and keeps the buttons", () => {
    const h = html("Could not answer the dialog.");
    expect(h).toContain('role="alert"');
    expect(h).toContain("Could not answer the dialog.");
    expect(h).toContain("Cancel");
    expect(html(null)).not.toContain('role="alert"');
  });

  test("a bopres for the dialog reaches listeners with its error", async () => {
    const { sock, feed } = await readyFeed();
    const got: unknown[] = [];
    feed.on("opres", (r) => got.push(r));
    sock.push({ type: "bopres", id: "b1", op: "dialog", ok: false, error: "No dialog is showing" });
    expect(got).toEqual([{ type: "bopres", id: "b1", op: "dialog", ok: false, error: "No dialog is showing" }]);
    feed.close();
  });

  test("the dialog is stale when the stream ends or another tab became active", () => {
    const tabs = (active: string) => [{ id: "t1", title: "", url: "", active: active === "t1" }, { id: "t2", title: "", url: "", active: active === "t2" }];
    expect(dialogStale("t1", { stream: "live", tabs: tabs("t1") })).toBe(false);
    expect(dialogStale("t1", { stream: "live", tabs: tabs("t2") })).toBe(true);
    expect(dialogStale("t1", { stream: "live", tabs: [] })).toBe(true);
    expect(dialogStale("t1", { stream: "ended", tabs: tabs("t1") })).toBe(true);
    expect(dialogStale(null, { stream: "live", tabs: tabs("t2") })).toBe(false);
  });
});

describe("IME", () => {
  test("composed text goes out as insert_text; an empty composition sends nothing", () => {
    expect(pasteInput("日本語")).toEqual({ type: "input_insert_text", text: "日本語" });
    expect(pasteInput("")).toBeNull();
  });

  test("keys during composition (isComposing or keyCode 229) are not sent", () => {
    expect(keyEvent("down", { key: "a", isComposing: true }, false)).toBeNull();
    expect(keyEvent("down", { key: "Process", keyCode: 229 }, false)).toBeNull();
    expect(keyEvent("up", { key: "a", keyCode: 229 }, false)).toBeNull();
    expect(keyEvent("down", { key: "a", keyCode: 65 }, false)).not.toBeNull();
  });
});

describe("copy", () => {
  test("Cmd+C on a Mac and Ctrl+C elsewhere is the copy key; other keys are not", () => {
    expect(isCopyKey({ key: "c", metaKey: true }, true)).toBe(true);
    expect(isCopyKey({ key: "C", ctrlKey: true }, false)).toBe(true);
    expect(isCopyKey({ key: "c", ctrlKey: true }, true)).toBe(false);
    expect(isCopyKey({ key: "c" }, false)).toBe(false);
    expect(isCopyKey({ key: "c", ctrlKey: true, shiftKey: true }, false)).toBe(false);
  });

  test("copy sends bcopy only (no key event) and resolves with the bclip text", async () => {
    const { sock, feed } = await readyFeed();
    const p = feed.copy("b1");
    expect(sock.sent).toEqual([{ type: "bcopy", id: "b1" }]);
    sock.push({ type: "bclip", id: "other", text: "no" });
    sock.push({ type: "bclip", id: "b1", text: "hello" });
    expect(await p).toBe("hello");
    feed.close();
  });

  test("copy rejects when the page refuses, and when the socket is down", async () => {
    const { sock, feed } = await readyFeed();
    const p = feed.copy("b1");
    sock.push({ type: "bopres", id: "b1", op: "copy", ok: false, error: "No selection access" });
    await expect(p).rejects.toThrow("No selection access");
    sock.readyState = 3;
    await expect(feed.copy("b1")).rejects.toThrow("Not connected");
    expect(COPY_WAIT_MS).toBeGreaterThan(0);
    feed.close();
  });

  test("writeClip hands the clipboard a promise item first, then falls back to writeText", async () => {
    const items: Record<string, Promise<Blob>>[] = [];
    class Item { constructor(public parts: Record<string, Promise<Blob>>) { items.push(parts); } }
    const wrote: unknown[] = [];
    const ok = await writeClip(Promise.resolve("abc"), { write: async (i) => void wrote.push(i) }, Item);
    expect(ok).toBe(true);
    expect(wrote.length).toBe(1);
    expect(await items[0]!["text/plain"]!.then((b) => b.text())).toBe("abc");

    const texts: string[] = [];
    const refused = { write: async () => { throw new Error("denied"); }, writeText: async (t: string) => void texts.push(t) };
    expect(await writeClip(Promise.resolve("abc"), refused, Item)).toBe(true);
    expect(texts).toEqual(["abc"]);
    expect(await writeClip(Promise.resolve("abc"), { writeText: async (t) => void texts.push(t) }, undefined)).toBe(true);
    expect(texts).toEqual(["abc", "abc"]);
  });

  test("writeClip reports failure, and leaves the clipboard alone for an empty selection", async () => {
    const broken = { writeText: async () => { throw new Error("no"); } };
    expect(await writeClip(Promise.resolve("abc"), broken, undefined)).toBe(false);
    expect(await writeClip(Promise.reject(new Error("page said no")), broken, undefined)).toBe(false);
    expect(COPY_FAILED.length).toBeGreaterThan(0);
    const texts: string[] = [];
    expect(await writeClip(Promise.resolve(""), { writeText: async (t) => void texts.push(t) }, undefined)).toBe(true);
    expect(texts).toEqual([]);
  });
});

describe("sideways scroll", () => {
  test("deltaX goes through; Shift+wheel maps deltaY to deltaX only when deltaX is 0", () => {
    expect(wheelDeltas({ deltaX: 30, deltaY: 10, deltaMode: 0 }, 800)).toEqual({ dx: 30, dy: 10 });
    expect(wheelDeltas({ deltaX: 0, deltaY: 120, deltaMode: 0, shiftKey: true }, 800)).toEqual({ dx: 120, dy: 0 });
    expect(wheelDeltas({ deltaX: 40, deltaY: 120, deltaMode: 0, shiftKey: true }, 800)).toEqual({ dx: 40, dy: 120 });
    expect(wheelDeltas({ deltaX: 0, deltaY: 3, deltaMode: 1, shiftKey: true }, 800)).toEqual({ dx: 48, dy: 0 });
  });

  test("the wheel input carries both deltas and the modifiers", () => {
    expect(wheelInput({ x: 1, y: 2 }, 120, 0, 8)).toEqual({ type: "input_mouse", eventType: "mouseWheel", x: 1, y: 2, button: "none", clickCount: 0, deltaX: 120, deltaY: 0, modifiers: 8 });
  });
});

describe("resize", () => {
  test("sends bresize with the size in CSS pixels once, after the area settles", async () => {
    const { sock, feed } = await readyFeed();
    const sender = new ResizeSender((w, h) => void feed.resize("b1", w, h), 10);
    sender.set(900, 500);
    sender.set(1000.4, 600.2);
    expect(sock.sent).toEqual([]);
    await new Promise((r) => setTimeout(r, 40));
    expect(sock.sent).toEqual([{ type: "bresize", id: "b1", w: 1000, h: 600 }]);
    sender.set(1000, 600);
    await new Promise((r) => setTimeout(r, 40));
    expect(sock.sent.length).toBe(1);
    sender.set(1200, 700);
    sender.stop();
    await new Promise((r) => setTimeout(r, 40));
    expect(sock.sent.length).toBe(1);
    feed.close();
  });
});

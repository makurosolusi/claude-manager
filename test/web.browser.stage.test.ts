import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserStage, escCloses, inputRefused, stageHint } from "../src/web/components/browser.stage.tsx";
import { session } from "./web.browser.view.test.ts";
import { tileWatch } from "../src/web/components/browser.tile.tsx";
import { BrowserFeed } from "../src/web/lib/use.browser.feed.ts";

// Opening and closing the stage switches the one subscription's mode (no bunsub, so the server keeps the stream);
// Esc closes the view only while watching.

class Sock {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() {}
}

describe("tile watch", () => {
  test("a staged tile keeps watching at full rate, even when off screen", () => {
    expect(tileWatch(true, false)).toEqual({ watch: true, mode: "thumb" });
    expect(tileWatch(true, true)).toEqual({ watch: true, mode: "stage" });
    expect(tileWatch(false, true)).toEqual({ watch: true, mode: "stage" });
    expect(tileWatch(false, false)).toEqual({ watch: false, mode: "thumb" });
  });

  test("open then close the stage: only mode switches go out, never a bunsub", async () => {
    const sock = new Sock();
    const feed = new BrowserFeed({ url: "ws://test/ws", createSocket: () => sock as never, getToken: async () => "tok" });
    await Promise.resolve();
    sock.onopen?.({});
    sock.onmessage?.({ data: JSON.stringify({ type: "ready" }) });
    for (const staged of [false, true, false]) feed.subscribe("b1", tileWatch(true, staged).mode); // what the tile's effect sends
    expect(sock.sent.slice(1)).toEqual([
      { type: "bsub", id: "b1", mode: "thumb", maxFps: 1 },
      { type: "bsub", id: "b1", mode: "stage", maxFps: 30 },
      { type: "bsub", id: "b1", mode: "thumb", maxFps: 1 },
    ]);
    feed.close();
  });
});

describe("stage Esc", () => {
  test("closes while watching; does nothing while driving", () => {
    expect(escCloses("Escape", false)).toBe(true);
    expect(escCloses("Escape", true)).toBe(false);
    expect(escCloses("Enter", false)).toBe(false);
  });
});

describe("stage while a question waits", () => {
  const stage = (over: Parameters<typeof session>[0] = {}) =>
    renderToStaticMarkup(createElement(BrowserStage, { session: session(over), feed: null, now: 0, error: null, onClose: () => {} }));
  const gate = { key: "", verb: "click", name: "Pay", at: 1, answer: null };
  const takeOver = (html: string) => html.match(/<button[^>]*>Take over</)?.[0] ?? "";

  test("says it waits for the owner, points at the question and leaves Yes as the only bright button", () => {
    const html = stage({ gate });
    expect(html).toContain("Waiting for you");
    expect(html).toContain("Answer the question above.");
    expect(html).not.toContain("You are watching");
    expect(takeOver(html)).toContain('data-variant="outline"');
  });

  test("without a question the take-over hint stays, its Esc sentence hidden at touch width", () => {
    const html = stage();
    expect(html).not.toContain("Waiting for you");
    expect(html).toContain('You are watching. Take over to click and type.<span class="max-sm:hidden"> Esc closes this view.</span>');
    expect(takeOver(html)).toContain('data-variant="default"');
  });
});

describe("stage input and hints", () => {
  test("a 403 refusal turns input off; other refusals do not", () => {
    expect(inputRefused({ id: "b1", error: "paired devices cannot type", status: 403 })).toBe(true);
    expect(inputRefused({ id: "b1", error: "taken", status: 409 })).toBe(false);
    expect(inputRefused(null)).toBe(false);
  });
  test("the hint follows the mode and who drives, with no command lines", () => {
    expect(stageHint("login", true, "shop")).toBe("Log in on the page, then press Done. The login is kept in profile shop.");
    expect(stageHint("own", true, "shop")).toContain("Close browser ends it");
    expect(stageHint("shared", true, "shop")).toContain("Hand back");
    expect(stageHint("shared", false, "shop")).toContain("Esc closes this view");
    for (const m of ["login", "own", "shared"] as const) expect(stageHint(m, true, "shop")).not.toMatch(/claude-manager|`/);
  });
});

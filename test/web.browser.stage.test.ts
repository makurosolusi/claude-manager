import { describe, expect, test } from "bun:test";
import { escCloses } from "../src/web/components/browser.stage.tsx";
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
      { type: "bsub", id: "b1", mode: "thumb" },
      { type: "bsub", id: "b1", mode: "stage" },
      { type: "bsub", id: "b1", mode: "thumb" },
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

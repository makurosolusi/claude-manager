import { describe, expect, spyOn, test } from "bun:test";
import type { BrowserFrame } from "../src/web/lib/browser.view.ts";
import { line, type LineView } from "../src/web/lib/line.ts";
import { decoderFor, forgetDecoders, FrameDecoder, IDLE_MS, viewStatus } from "../src/web/lib/use.browser.canvas.ts";
import { BrowserFeed } from "../src/web/lib/use.browser.feed.ts";

/** A bitmap stand-in that records close(). */
function bitmap(name: string) {
  const b = { name, width: 1275, height: 720, closed: false, close: () => void (b.closed = true) };
  return b as unknown as ImageBitmap & { name: string; closed: boolean };
}

/** A decode the test resolves by hand, to hold one decode in flight. */
function manualDecode() {
  const calls: { data: string; done: (b: ImageBitmap) => void; fail: (e: Error) => void }[] = [];
  const decode = (data: string) => new Promise<ImageBitmap>((done, fail) => calls.push({ data, done, fail }));
  return { calls, decode };
}
const frame = (seq: number, over: Partial<BrowserFrame> = {}): BrowserFrame => ({ id: "b1", seq, data: `F${seq}AAAA`, w: 1440, h: 813, ...over });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("frame decoder", () => {
  test("one decode at a time; a newer frame replaces a waiting one; each drawn frame is acked", async () => {
    const { calls, decode } = manualDecode();
    const dec = new FrameDecoder(decode, () => 1000);
    const drawn: string[] = [];
    const acks: number[] = [];
    dec.attach((d) => drawn.push((d.bitmap as unknown as { name: string }).name));
    dec.push(frame(1), (s) => acks.push(s));
    dec.push(frame(2), (s) => acks.push(s)); // waits
    dec.push(frame(3), (s) => acks.push(s)); // replaces 2
    expect(calls).toHaveLength(1);
    calls[0]!.done(bitmap("one"));
    await tick();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.data).toBe("F3AAAA");
    calls[1]!.done(bitmap("three"));
    await tick();
    expect(drawn).toEqual(["one", "three"]);
    expect(acks).toEqual([1, 3]); // cumulative: 3 covers 2
  });

  test("keeps the last picture: a view attached later draws it at once, and the old bitmap is freed on replace", async () => {
    const { calls, decode } = manualDecode();
    const dec = new FrameDecoder(decode, () => 0);
    const first = bitmap("one");
    dec.push(frame(1), () => {});
    calls[0]!.done(first);
    await tick();
    const late: string[] = [];
    dec.attach((d) => late.push((d.bitmap as unknown as { name: string }).name));
    expect(late).toEqual(["one"]);
    expect(dec.last).toMatchObject({ w: 1440, h: 813 }); // clicks map against the page size, not the bitmap's 1275x720
    dec.push(frame(2), () => {});
    calls[1]!.done(bitmap("two"));
    await tick();
    expect(first.closed).toBe(true);
    expect(late).toEqual(["one", "two"]);
  });

  test("a picture keeps the `app` of the frame it was decoded from, not of the newest one", async () => {
    const { calls, decode } = manualDecode();
    const dec = new FrameDecoder(decode);
    const apps: unknown[] = [];
    dec.attach((d) => apps.push(d.app));
    dec.push(frame(1, { app: null }), () => {});
    dec.push(frame(2, { app: "Safari" }), () => {});
    calls[0]!.done(bitmap("one"));
    await tick();
    expect(apps).toEqual([null]);
    calls[1]!.done(bitmap("two"));
    await tick();
    dec.push(frame(3), () => {}); // a browser's
    calls[2]!.done(bitmap("three"));
    await tick();
    expect(apps).toEqual([null, "Safari", undefined]);
  });

  test("the same pushed frame from the tile and the stage is decoded once", () => {
    const { calls, decode } = manualDecode();
    const dec = new FrameDecoder(decode);
    const f = frame(1);
    dec.push(f, () => {});
    dec.push(f, () => {});
    expect(calls).toHaveLength(1);
  });

  test("a frame that fails to decode is still acked, so the stream goes on", async () => {
    const { calls, decode } = manualDecode();
    const dec = new FrameDecoder(decode);
    const acks: number[] = [];
    const warn = console.warn;
    const warned: string[] = [];
    console.warn = (m: string) => void warned.push(m);
    try {
      dec.push(frame(7), (s) => acks.push(s));
      calls[0]!.fail(new Error("bad jpeg"));
      await tick();
    } finally {
      console.warn = warn;
    }
    expect(acks).toEqual([7]);
    expect(dec.last).toBeNull();
    expect(warned[0]).toContain("frame 7 of b1 could not be decoded: bad jpeg");
  });

  test("a frame without seq (an old server) is drawn and not acked", async () => {
    const { calls, decode } = manualDecode();
    const dec = new FrameDecoder(decode);
    const acks: number[] = [];
    dec.push({ id: "b1", data: "AAAA", w: 10, h: 10 }, (s) => acks.push(s));
    calls[0]!.done(bitmap("x"));
    await tick();
    expect(dec.last).not.toBeNull();
    expect(acks).toEqual([]);
  });

  test("fps and KB/s over the last window", async () => {
    let now = 0;
    const dec = new FrameDecoder(async () => bitmap("x"), () => now);
    for (let i = 1; i <= 6; i++) {
      now = i * 500;
      dec.push(frame(i, { data: "A".repeat(4096) }), () => {});
      await tick();
    }
    expect(dec.stats(3000)).toEqual({ fps: 2, kbps: 6 }); // 6 frames × 3 KB in 3 s
    expect(dec.stats(100_000)).toEqual({ fps: 0, kbps: 0 });
  });

  test("a picture that finishes decoding after dispose is freed, not kept or drawn", async () => {
    const { calls, decode } = manualDecode();
    const dec = new FrameDecoder(decode);
    const drawn: unknown[] = [];
    const acks: number[] = [];
    dec.attach((d) => drawn.push(d));
    dec.push(frame(1), (s) => acks.push(s));
    dec.dispose();
    const late = bitmap("late");
    calls[0]!.done(late);
    await tick();
    expect(late.closed).toBe(true);
    expect(dec.last).toBeNull();
    expect(drawn).toEqual([]);
    expect(acks).toEqual([]);
  });

  test("forgetting ended sessions frees their pictures", async () => {
    const d = decoderFor("gone");
    const b = bitmap("x");
    d.last = { bitmap: b, w: 1, h: 1, at: 0 };
    forgetDecoders(["other"]);
    expect(b.closed).toBe(true);
    expect(decoderFor("gone")).not.toBe(d);
  });
});

describe("status chip", () => {
  test("connecting, live, idle with the last picture kept, ended, reconnecting", () => {
    expect(viewStatus({ connected: false, stream: null, lastAt: null, now: 0 })).toBe("connecting");
    expect(viewStatus({ connected: true, stream: "connecting", lastAt: null, now: 0 })).toBe("connecting");
    expect(viewStatus({ connected: true, stream: "live", lastAt: 1000, now: 1000 + IDLE_MS })).toBe("live");
    expect(viewStatus({ connected: true, stream: "live", lastAt: 1000, now: 1001 + IDLE_MS })).toBe("idle");
    expect(viewStatus({ connected: true, stream: "ended", lastAt: 1000, now: 1000 })).toBe("ended");
    expect(viewStatus({ connected: false, stream: "live", lastAt: 1000, now: 1000 })).toBe("reconnecting");
  });
});

class Sock {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() {}
  push(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

describe("the feed and the line", () => {
  const setup = async () => {
    const socks: Sock[] = [];
    const waits: { fn: () => void; ms: number }[] = [];
    let back = () => {};
    const view = spyOn(line, "view").mockReturnValue({ lost: false });
    const on = spyOn(line, "on").mockImplementation((cb) => { back = cb; return () => { back = () => {}; }; });
    const set = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms: number) => waits.push({ fn, ms })) as never);
    const clear = spyOn(globalThis, "clearTimeout").mockImplementation(((id: number) => { waits[id - 1]!.fn = () => {}; }) as never);
    const feed = new BrowserFeed({ url: "ws://test/ws", createSocket: () => { const s = new Sock(); socks.push(s); return s as never; }, getToken: async () => "tok" });
    const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
    await settle();
    return {
      socks, waits, feed, settle,
      drop: () => socks.at(-1)!.onclose?.({ code: 1006 }),
      say: async (next: LineView) => { view.mockReturnValue(next); back(); await settle(); },
      undo: () => { feed.close(); for (const s of [view, on, set, clear]) s.mockRestore(); },
    };
  };

  test("an ordinary drop keeps its growing waits; the end of a loss connects at once and starts them over", async () => {
    const t = await setup();
    try {
      for (const ms of [1000, 2000, 4000]) {
        t.drop();
        expect(t.waits.at(-1)!.ms).toBe(ms);
        if (ms < 4000) { t.waits.at(-1)!.fn(); await t.settle(); }
      }
      await t.say({ lost: true });
      expect(t.socks).toHaveLength(3);
      await t.say({ lost: false, backAt: 5 });
      expect(t.socks).toHaveLength(4);
      await t.say({ lost: false, backAt: 9 }); // a try is under way: it goes on alone
      t.waits.at(-1)!.fn(); // the wait that was ended does nothing any more
      await t.settle();
      expect(t.socks).toHaveLength(4);
      t.drop();
      expect(t.waits.at(-1)!.ms).toBe(1000);
      t.feed.close();
      await t.say({ lost: false, backAt: 12 });
      expect(t.socks).toHaveLength(4);
    } finally {
      t.undo();
    }
  });
});

describe("feed acks and state", () => {
  test("acks go out as back {id, seq}; bstate is kept per session and pushed", async () => {
    const sock = new Sock();
    const feed = new BrowserFeed({ url: "ws://test/ws", createSocket: () => sock as never, getToken: async () => "tok" });
    await Promise.resolve();
    sock.onopen?.({});
    expect(feed.ack("b1", 4)).toBe(false); // not ready: dropped
    sock.push({ type: "ready" });
    expect(feed.connected).toBe(true);
    expect(feed.ack("b1", 4)).toBe(true);
    expect(sock.sent.at(-1)).toEqual({ type: "back", id: "b1", seq: 4 });
    const states: string[] = [];
    feed.on("state", (s) => states.push(`${s.id}:${s.stream}`));
    const state = { type: "bstate", id: "b1", url: "example.com/", tabs: [{ id: "t1", title: "Ex", url: "example.com/", active: true }], stream: "live", loading: false };
    sock.push(state);
    expect(states).toEqual(["b1:live"]);
    expect(feed.state("b1")).toMatchObject({ url: "example.com/", stream: "live" });
    expect(feed.state("b2")).toBeNull();
    feed.close();
  });
});

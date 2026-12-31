import { describe, expect, test } from "bun:test";
import type { MessagesState } from "../src/messages/messages.apps.ts";
import { startMessagesWatch, type WatchDeps } from "../src/server/messages.watch.ts";

const WA = "net.whatsapp.WhatsApp";
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** A fake clock, host call and stream. */
function rig(key: string | null = "k1") {
  const timers: { at: number; fn: () => void }[] = [];
  const r = {
    now: 0,
    reads: 0,
    closed: 0,
    state: "ok" as MessagesState,
    key,
    gives: [] as unknown[],
    streams: [] as { args: unknown; send(watch?: boolean): void; end(): void; fail(): void }[],
    giving: (): Promise<unknown> => Promise.resolve({ ok: true }),
  };
  const deps: WatchDeps = {
    read: async () => (r.reads++, { state: r.state, apps: [{ id: WA, name: "WhatsApp", badge: "3", count: 3, from: undefined }] }),
    call: (async (req: { args: unknown }, opts: unknown) => {
      expect(opts).toEqual({ gapRetry: false });
      r.gives.push(req.args);
      return r.giving();
    }) as never,
    stream: (req, opts) => {
      r.streams.push({
        args: req,
        send: (watch) => opts.onEvent({ type: "messages", watch }),
        end: () => opts.onClose!(),
        fail: () => opts.onError!(new Error("unknown verb")),
      });
      return () => void r.closed++;
    },
    readKey: async () => r.key,
    after: (ms, fn) => {
      const timer = { at: r.now + ms, fn };
      timers.push(timer);
      return () => void (timers.indexOf(timer) >= 0 && timers.splice(timers.indexOf(timer), 1));
    },
  };
  const pass = async (ms: number) => {
    const end = r.now + ms;
    for (;;) {
      await settle();
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers.splice(timers.indexOf(next), 1);
      r.now = next.at;
      next.fn();
    }
    r.now = end;
  };
  return Object.assign(r, { pass, stop: startMessagesWatch(deps), stream: () => r.streams.at(-1)! });
}

describe("startMessagesWatch", () => {
  test("case 10: nobody watching reads nothing", async () => {
    const r = rig();
    await r.pass(3_600_000);
    expect(r.stream().args).toEqual({ verb: "messages.follow", args: { key: "k1" } });
    r.stream().send(undefined); // a frame without `watch`
    await r.pass(60_000);
    expect([r.reads, r.gives.length]).toEqual([0, 0]);
  });

  test("case 8: a give now and every 10 s, none after watch false", async () => {
    const r = rig();
    await settle();
    r.stream().send(true);
    await r.pass(15_000);
    r.stream().send(true); // repeated: the rhythm stays
    await r.pass(20_000);
    expect(r.gives).toEqual(Array(4).fill({ key: "k1", apps: [{ id: WA, name: "WhatsApp", badge: "3" }] }));
    r.stream().send(false);
    await r.pass(60_000);
    expect([r.reads, r.gives.length]).toEqual([4, 4]);
  });

  test("off, permission and unsupported give [], failed gives nothing", async () => {
    for (const state of ["off", "permission", "unsupported", "failed"] as const) {
      const r = rig();
      r.state = state;
      await settle();
      r.stream().send(true);
      await settle();
      expect(r.gives).toEqual(state === "failed" ? [] : [{ key: "k1", apps: [] }]);
      r.stop();
    }
  });

  test("one give at a time", async () => {
    const r = rig();
    const slow = Promise.withResolvers<unknown>();
    r.giving = () => slow.promise;
    await settle();
    r.stream().send(true);
    await r.pass(30_000);
    r.stream().send(false);
    r.stream().send(true);
    await settle();
    expect(r.gives.length).toBe(1);
    slow.reject(new Error("host gone"));
    r.giving = () => Promise.resolve({ ok: true });
    await r.pass(10_000);
    expect(r.gives.length).toBe(2);
  });

  test("a lost stream stops reading and comes back after 60 s with the new key", async () => {
    for (const how of ["end", "fail"] as const) {
      const r = rig();
      await settle();
      r.stream().send(true);
      await settle();
      r.key = "k2";
      const first = r.stream();
      first[how]();
      first.end(); // twice: still one new stream
      first.send(true);
      await r.pass(59_999);
      expect([r.streams.length, r.reads, r.closed]).toEqual([1, 1, 1]);
      await r.pass(1);
      expect(r.streams.length).toBe(2);
      expect(r.stream().args).toEqual({ verb: "messages.follow", args: { key: "k2" } });
      r.stop();
    }
  });

  test("no key: no stream until there is one", async () => {
    const r = rig(null);
    await r.pass(60_000);
    expect(r.streams.length).toBe(0);
    r.key = "k1";
    await r.pass(60_000);
    expect(r.streams.length).toBe(1);
  });

  test("stop closes the stream and ends the reading", async () => {
    const r = rig();
    await settle();
    r.stream().send(true);
    await settle();
    r.stop();
    r.stream().end();
    await r.pass(120_000);
    expect([r.reads, r.closed, r.streams.length]).toEqual([1, 1, 1]);
  });
});

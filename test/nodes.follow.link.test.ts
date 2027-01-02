import { expect, test } from "bun:test";
import { HostCallError, HostDownError, type hostCall, type StreamOptions, type hostStream } from "../src/host/host.client.ts";
import type { LinkFrame } from "../src/messages/messages.apps.ts";
import { hostLink, LINK_RETRY_MS } from "../src/nodes/nodes.follow.link.ts";

const flush = () => new Promise<void>((r) => setTimeout(r, 1));
const app = (badge: string) => ({ id: "a", name: "A", badge });

function rig() {
  const streams: { args: unknown; opts: StreamOptions; ended: number }[] = [];
  const calls: { args: unknown; gapRetry?: boolean; done: (err?: Error) => void }[] = [];
  const timers: { ms: number; fn: () => void; dead: boolean }[] = [];
  const told: LinkFrame[] = [];
  const keys: (string | null)[] = [];
  let key: string | null = "k1";
  const open = hostLink({
    stream: ((req, opts) => { const s = { args: req, opts, ended: 0 }; streams.push(s); return () => { s.ended++; s.opts.onClose?.(); }; }) as typeof hostStream,
    call: ((req, opts) => new Promise((resolve, reject) => { calls.push({ args: req, gapRetry: opts?.gapRetry, done: (err) => (err ? reject(err) : resolve({ ok: true } as never)) }); })) as typeof hostCall,
    readKey: async () => { keys.push(key); return key; },
    setTimer: (fn, ms) => { const t = { ms, fn, dead: false }; timers.push(t); return () => { t.dead = true; }; },
  });
  const peer = open("p1", (f) => told.push(f));
  return { peer, streams, calls, timers, told, keys, setKey: (k: string | null) => { key = k; } };
}

test("follows with the key and principal and passes messages events on", async () => {
  const r = rig();
  await flush();
  expect(r.streams[0]!.args).toEqual({ verb: "messages.follow", args: { key: "k1", principal: "p1" } });
  r.streams[0]!.opts.onEvent({ type: "messages", watch: true });
  r.streams[0]!.opts.onEvent({ type: "sound" } as never);
  expect(r.told).toEqual([{ watch: true, badges: undefined }]);
  r.peer.close();
});

test("gives one call at a time, merging what waits, and leaves out wrong values", async () => {
  const r = rig();
  r.peer.hear({ watch: "yes", badges: {} });
  r.peer.hear({});
  await flush();
  expect(r.calls).toHaveLength(0);
  r.peer.hear({ badges: [app("1")], watch: "yes" });
  await flush();
  expect(r.calls[0]!.args).toEqual({ verb: "messages.give", args: { key: "k1", principal: "p1", apps: [app("1")] } });
  expect(r.calls[0]!.gapRetry).toBe(false);
  r.peer.hear({ badges: [app("2")] });
  r.peer.hear({ watch: true });
  r.peer.hear({ badges: [app("3")] });
  await flush();
  expect(r.calls).toHaveLength(1);
  r.calls[0]!.done(new Error("403"));
  await flush();
  expect(r.calls[1]!.args).toEqual({ verb: "messages.give", args: { key: "k1", principal: "p1", watch: true, apps: [app("3")] } });
  r.calls[1]!.done();
  r.peer.close();
});

test("ears frames go one by one in order, the numbers beside them; a stop passes the sound it makes useless", async () => {
  const r = rig();
  await flush();
  r.streams[0]!.opts.onEvent({ type: "messages", ears: { ask: true } });
  expect(r.told).toEqual([{ watch: undefined, badges: undefined, ears: { ask: true } }]);
  for (const ears of ["text", null, 7]) r.peer.hear({ ears });
  await flush();
  expect(r.calls).toHaveLength(0);
  r.peer.hear({ ears: { started: "c1" } });
  await flush();
  for (const ears of [{ clip: "c2", part: 0, of: 1, data: "AAAA" }, { play: "c2" }, { ended: "c1" }, { stop: true }, { play: "c3" }]) r.peer.hear({ ears });
  r.peer.hear({ badges: [app("2")] });
  for (let i = 0; i < 4; i++) { r.calls[i]!.done(); await flush(); }
  expect(r.calls.map((c) => (c.args as { args: object }).args)).toEqual([
    { key: "k1", principal: "p1", ears: { started: "c1" } },
    { key: "k1", principal: "p1", ears: { ended: "c1" }, apps: [app("2")] },
    { key: "k1", principal: "p1", ears: { stop: true } },
    { key: "k1", principal: "p1", ears: { play: "c3" } },
  ]);
  r.peer.close();
});

test("an ended or refused stream is tried again after 30 s with the key read afresh", async () => {
  const r = rig();
  await flush();
  r.streams[0]!.opts.onError!(new Error("unknown verb"));
  r.streams[0]!.opts.onClose!();
  expect(r.streams[0]!.ended).toBe(1);
  expect(r.timers.map((t) => t.ms)).toEqual([LINK_RETRY_MS]);
  r.streams[0]!.opts.onEvent({ type: "messages", watch: true });
  expect(r.told).toEqual([]);
  r.setKey(null);
  r.timers[0]!.fn();
  await flush();
  expect(r.streams).toHaveLength(1);
  expect(r.timers).toHaveLength(2);
  r.setKey("k2");
  r.timers[1]!.fn();
  await flush();
  expect(r.streams[1]!.args).toEqual({ verb: "messages.follow", args: { key: "k2", principal: "p1" } });
  r.peer.close();
});

const conflict = () => new HostCallError("no open messages.follow for this principal", 409, "conflict");
/** A rig with one give in flight. */
async function giving() {
  const r = rig();
  await flush();
  r.peer.hear({ watch: true });
  await flush();
  return r;
}

test("a give refused with conflict ends the stream and registers again after the wait", async () => {
  const r = await giving();
  r.calls[0]!.done(conflict());
  await flush();
  expect(r.streams[0]!.ended).toBe(1);
  expect(r.streams).toHaveLength(1);
  expect(r.timers.map((t) => t.ms)).toEqual([LINK_RETRY_MS]);
  // refused again while waiting: no second timer
  r.peer.hear({ watch: false });
  await flush();
  r.calls[1]!.done(conflict());
  await flush();
  expect(r.timers).toHaveLength(1);
  r.timers[0]!.fn();
  await flush();
  expect(r.streams).toHaveLength(2);
  r.peer.hear({ watch: true });
  await flush();
  r.calls[2]!.done();
  await flush();
  expect(r.calls).toHaveLength(3);
  expect(r.streams[1]!.ended).toBe(0);
  r.peer.close();
});

test("a give that fails because the host is down adds no registration", async () => {
  const r = await giving();
  r.calls[0]!.done(new HostDownError("/tmp/none"));
  await flush();
  expect(r.streams[0]!.ended).toBe(0);
  expect(r.timers).toHaveLength(0);
  r.peer.close();
});

test("a conflict after close, or of an attempt already lost, starts nothing", async () => {
  const closed = await giving();
  closed.peer.close();
  closed.calls[0]!.done(conflict());
  await flush();
  expect(closed.timers).toHaveLength(0);
  expect(closed.streams[0]!.ended).toBe(1);

  const r = await giving();
  r.streams[0]!.opts.onClose!();
  r.timers[0]!.fn();
  await flush();
  r.calls[0]!.done(conflict());
  await flush();
  expect(r.timers).toHaveLength(1);
  expect(r.streams[1]!.ended).toBe(0);
  r.peer.close();
});

test("close ends the stream, the timer and further calls", async () => {
  const r = rig();
  await flush();
  r.peer.hear({ watch: true });
  await flush();
  r.peer.hear({ watch: false });
  r.peer.close();
  r.calls[0]!.done();
  r.peer.hear({ watch: true });
  await flush();
  expect(r.calls).toHaveLength(1);
  expect(r.streams[0]!.ended).toBe(1);
  expect(r.timers).toHaveLength(0);

  const waiting = rig();
  await flush();
  waiting.streams[0]!.opts.onClose!();
  waiting.peer.close();
  expect(waiting.timers[0]!.dead).toBe(true);

  const early = rig();
  early.peer.close();
  await flush();
  expect(early.streams).toHaveLength(0);
});

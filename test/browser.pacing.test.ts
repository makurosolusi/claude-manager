import { expect, test } from "bun:test";
import { FRAME_BUFFER_LIMIT, type FrameWs } from "../src/server/browser.frames.ts";
import { Pacer, REMOTE_STAGE_FPS, STAGE_FPS, STAGE_WINDOW, THUMB_UPSTREAM_FPS, upstreamFps, type Latest } from "../src/server/browser.pacing.ts";

// Per-viewer ack pacing: at most STAGE_WINDOW frames unacked, a newer frame replaces a waiting one, a lost ack is
// forgotten after the ack timeout, and a backed-up socket loses frames without being closed.

/** A viewer on a fake socket fed by a frame source the test advances. */
function rig(o: { mode?: "thumb" | "stage"; remote?: boolean; ackMs?: number; thumbMs?: number; maxFps?: number | null } = {}) {
  const sent: number[] = [];
  const sock = { buffered: 0, closed: false };
  const ws = { readyState: 1, getBufferedAmount: () => sock.buffered, send: (m: string) => (sent.push(JSON.parse(m).seq), m.length), close: () => void (sock.closed = true) } as unknown as FrameWs;
  let latest: Latest | null = null;
  let drops = 0;
  const v = new Pacer(ws, o.mode ?? "stage", o.maxFps ?? null, { remote: !!o.remote, thumbMs: o.thumbMs ?? 1000, ackMs: o.ackMs, latest: () => latest, onDrop: () => drops++ });
  const frame = (seq: number) => {
    latest = { seq, json: JSON.stringify({ type: "bframe", seq }) };
    v.offer();
  };
  return { v, sent, sock, frame, drops: () => drops };
}

test("two frames in flight, then newer frames replace the waiting one until an ack", async () => {
  const r = rig();
  r.frame(1);
  await Bun.sleep(40);
  r.frame(2);
  await Bun.sleep(40);
  for (const seq of [3, 4, 5]) r.frame(seq);
  expect(r.sent).toEqual([1, 2]);
  expect(r.v.pending).toBe(STAGE_WINDOW);
  r.v.ack(1);
  expect(r.sent).toEqual([1, 2, 5]); // the newest, not 3 and 4
  r.v.ack(5); // cumulative: 2 and 5 are done
  expect(r.v.pending).toBe(0);
  r.v.stop();
});

test("an ack that never comes is forgotten after the timeout, so the viewer gets the newest frame", async () => {
  const r = rig({ ackMs: 150 });
  r.frame(1);
  await Bun.sleep(40);
  r.frame(2);
  await Bun.sleep(40);
  r.frame(3);
  expect(r.sent).toEqual([1, 2]);
  await Bun.sleep(200);
  expect(r.sent).toEqual([1, 2, 3]);
  r.v.stop();
});

test("frame rate per viewer: loopback stage 30, remote stage 15, maxFps lowers it, thumb by its interval", async () => {
  expect(rig().v.fps()).toBe(STAGE_FPS);
  expect(rig({ remote: true }).v.fps()).toBe(REMOTE_STAGE_FPS);
  expect(rig({ remote: true, maxFps: 30 }).v.fps()).toBe(REMOTE_STAGE_FPS);
  expect(rig({ maxFps: 5 }).v.fps()).toBe(5);
  expect(rig({ mode: "thumb", thumbMs: 1000 }).v.fps()).toBe(1);
  const t = rig({ mode: "thumb", thumbMs: 200 });
  t.frame(1);
  t.frame(2);
  t.frame(3);
  expect(t.sent).toEqual([1]);
  await Bun.sleep(260);
  expect(t.sent).toEqual([1, 3]); // the frame current at the end of the interval
  t.v.stop();
});

test("a backed-up socket loses the frame and is never closed; it gets frames again once drained", async () => {
  const r = rig();
  r.sock.buffered = FRAME_BUFFER_LIMIT;
  r.frame(1);
  expect([r.sent, r.drops(), r.sock.closed]).toEqual([[], 1, false]);
  r.sock.buffered = 0;
  await Bun.sleep(40);
  r.frame(2);
  expect(r.sent).toEqual([2]);
  r.v.stop();
});

test("upstream rate: the most any stage asked for (each capped as for its viewer), thumbs alone and low asks the low one", () => {
  expect(upstreamFps([rig({ mode: "thumb" }).v])).toBe(THUMB_UPSTREAM_FPS);
  expect(upstreamFps([rig({ mode: "thumb" }).v, rig({}).v])).toBe(STAGE_FPS);
  expect(upstreamFps([rig({ mode: "thumb" }).v, rig({ remote: true }).v])).toBe(REMOTE_STAGE_FPS);
  expect(upstreamFps([rig({ maxFps: 10 }).v])).toBe(10); // the workspace panel asks for 10
  expect(upstreamFps([rig({ maxFps: 10 }).v, rig({ maxFps: 5 }).v])).toBe(10);
  expect(upstreamFps([rig({ maxFps: 1 }).v])).toBe(THUMB_UPSTREAM_FPS);
  expect(upstreamFps([])).toBe(THUMB_UPSTREAM_FPS);
});

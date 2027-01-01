import { afterEach, expect, spyOn, test } from "bun:test";
import type { Upstream, UpstreamFrame } from "../src/server/browser.frames.ts";
import { openDesktopUpstream, type DesktopSource } from "../src/server/desktop.stream.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

// The capture loop of the live picture: one capture at a time, paced by the ack and the rate cap, released once.

let up: Upstream | null = null;
afterEach(async () => {
  await up?.stop();
  up = null;
});

/** `behave` decides each capture; the default gives a small picture at once. */
function rig(o: { maxFps?: number; retryMs?: number; behave?: (n: number) => Promise<void> | void } = {}) {
  const r = { calls: [] as number[], running: 0, most: 0, released: 0, watched: 0, frames: [] as UpstreamFrame[], ended: [] as string[] };
  const source: DesktopSource = {
    enabled: () => true,
    watching: () => (r.watched++, () => void r.released++),
    frame: async () => {
      r.calls.push(Date.now());
      r.most = Math.max(r.most, ++r.running);
      try {
        await o.behave?.(r.calls.length);
        return { data: "aGk=", w: 100, h: 50, app: r.calls.length === 1 ? null : "Safari" };
      } finally {
        r.running--;
      }
    },
  };
  up = openDesktopUpstream({ frame: (f) => r.frames.push(f), state: () => {}, ended: (why) => r.ended.push(why) }, { source, maxFps: o.maxFps, retryMs: o.retryMs });
  return r;
}

test("the next capture only after the ack of the last one", async () => {
  const r = rig({ maxFps: 5 });
  await Bun.sleep(450);
  expect([r.calls.length, r.frames.length]).toEqual([1, 1]);
  up!.ack(999); // not the last frame's
  await Bun.sleep(30);
  expect(r.calls.length).toBe(1);
  up!.ack(r.frames[0]!.seq!);
  await Bun.sleep(30);
  expect(r.frames.map((f) => [f.seq, f.data, f.w, f.h, f.app])).toEqual([[1, "aGk=", 100, 50, null], [2, "aGk=", 100, 50, "Safari"]]);
});

test("never more than five a second, whatever is asked, and one at a time", async () => {
  const r = rig({ maxFps: 30, behave: () => Bun.sleep(10) });
  const acks = setInterval(() => r.frames.length && up!.ack(r.frames.at(-1)!.seq!), 5);
  await Bun.sleep(900);
  clearInterval(acks);
  expect(r.calls.length).toBeGreaterThanOrEqual(3);
  expect(r.calls.length).toBeLessThanOrEqual(5);
  for (let i = 1; i < r.calls.length; i++) expect(r.calls[i]! - r.calls[i - 1]!).toBeGreaterThanOrEqual(195);
  expect(r.most).toBe(1);
});

test("stop releases once and captures no more, also during a capture; nothing can be sent", async () => {
  const r = rig({ behave: () => Bun.sleep(50) });
  expect(up!.send([{ type: "input_mouse" }])).toBe(false);
  await Bun.sleep(10);
  await up!.stop();
  await up!.stop();
  up!.ack(1);
  await Bun.sleep(300);
  expect([r.watched, r.released, r.calls.length, r.frames.length]).toEqual([1, 1, 1, 0]);
});

test("a failed capture is tried again without ending the view", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const r = rig({
      retryMs: 20,
      behave: (n) => {
        if (n < 3) throw Object.assign(new Error("no answer"), { code: "helper" });
      },
    });
    await Bun.sleep(150);
    expect([r.calls.length, r.frames.length, r.ended, r.released]).toEqual([3, 1, [], 0]);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});

test("turned off ends the view and releases once", async () => {
  const r = rig({
    retryMs: 20,
    behave: () => {
      throw Object.assign(new Error("off"), { code: "off" });
    },
  });
  await Bun.sleep(100);
  await up!.stop();
  expect([r.calls.length, r.ended, r.released]).toEqual([1, [`${DESKTOP_NAME} is off`], 1]);
});

import { describe, expect, test } from "bun:test";
import { createServerPreview, LIVE_FALLBACK, startLivePreview, type PreviewAnswer } from "../src/web/lib/live.fallback.ts";
import type { Live } from "../src/web/lib/live.transcript.ts";

// The conversation mic's live preview (T-811): the server fallback is gated on the voice detector, so silence before the owner speaks is
// never sent; after speech starts the first preview comes at LIVE_FALLBACK.firstMs, then one every everyMs, until the turn's recording stops.

function fakeTimers() {
  let now = 0;
  let seq = 0;
  const jobs = new Map<number, { at: number; fn: () => void; every: number | null }>();
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number) => { jobs.set(++seq, { at: now + ms, fn, every: null }); return seq; },
      clearTimeout: (h: never) => { jobs.delete(h as number); },
      setInterval: (fn: () => void, ms: number) => { jobs.set(++seq, { at: now + ms, fn, every: ms }); return seq; },
      clearInterval: (h: never) => { jobs.delete(h as number); },
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...jobs.entries()].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, j] = due;
        now = j.at;
        if (j.every === null) jobs.delete(id); else j.at += j.every;
        j.fn();
      }
      now = end;
    },
    get pending() { return jobs.size; },
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

function harness() {
  const t = fakeTimers();
  const calls: { clip: Blob; answer: (a: PreviewAnswer) => void }[] = [];
  const send = (clip: Blob) => new Promise<PreviewAnswer>((answer) => calls.push({ clip, answer }));
  let fail: ((why: string) => void) | undefined;
  const browser: Live & { fail: (why: string) => void } = {
    start: (_onText, onFail) => { fail = onFail; },
    stop: () => "",
    fail: (why) => fail?.(why),
  };
  const seen: string[] = [];
  const reasons: string[] = [];
  const live = startLivePreview({
    browser, gated: true, timers: t.timers, onText: (x) => seen.push(x), onReason: (r) => reasons.push(r),
    server: (cb) => createServerPreview({ ...cb, send, type: "audio/webm" }),
  });
  /** One timeslice chunk every second, as the recorder gives them. */
  const record = (ms: number) => { for (let i = 0; i < ms / 1000; i++) { live.add(new Blob([`c${i}`])); t.advance(1000); } };
  return { t, calls, browser, seen, reasons, live, record };
}

describe("the gated live preview (conversation mode)", () => {
  test("no preview during the silence before speech, even with the browser's recognition failing", () => {
    const h = harness();
    h.browser.fail("the browser's speech recognition failed (network)");
    expect(h.live.mode).toBe("server");
    h.record(30_000);
    expect(h.calls).toHaveLength(0);
    expect(h.t.pending).toBe(0);
    h.live.stop();
  });

  test("after speech starts: the first preview at firstMs, then one every everyMs, with every chunk from the start", async () => {
    const h = harness();
    h.browser.fail("network");
    h.record(2000);
    h.live.speech();
    h.live.speech(); // a second call changes nothing
    h.t.advance(LIVE_FALLBACK.firstMs - 1);
    expect(h.calls).toHaveLength(0);
    h.live.add(new Blob(["c2"]));
    h.t.advance(1);
    expect(h.calls).toHaveLength(1);
    expect(await h.calls[0]!.clip.text()).toBe("c0c1c2");
    h.calls[0]!.answer({ text: "halo" });
    await flush();
    expect(h.seen).toEqual(["halo"]);
    h.live.add(new Blob(["c3"]));
    h.t.advance(LIVE_FALLBACK.everyMs - 1);
    expect(h.calls).toHaveLength(1);
    h.t.advance(1);
    expect(h.calls).toHaveLength(2);
    expect(h.live.stop()).toBe("halo");
  });

  test("the turn's recording stops: no more previews, and a late answer is dropped", async () => {
    const h = harness();
    h.browser.fail("network");
    h.live.add(new Blob(["a"]));
    h.live.speech();
    h.t.advance(LIVE_FALLBACK.firstMs);
    expect(h.calls).toHaveLength(1);
    h.live.stop();
    expect(h.t.pending).toBe(0);
    h.calls[0]!.answer({ text: "late" });
    await flush();
    h.live.add(new Blob(["b"]));
    h.t.advance(20_000);
    expect([h.calls.length, h.seen]).toEqual([1, []]);
  });

  test("stopped before the first preview was due: nothing is sent", () => {
    const h = harness();
    h.browser.fail("network");
    h.live.add(new Blob(["a"]));
    h.live.speech();
    h.t.advance(LIVE_FALLBACK.firstMs - 1);
    h.live.stop();
    h.t.advance(20_000);
    expect(h.calls).toHaveLength(0);
  });

  test("a working browser keeps its grace from the speech onset, not from the mic opening", () => {
    const h = harness();
    h.live.add(new Blob(["a"]));
    h.t.advance(10_000); // a quiet room: the browser hearing nothing is no reason to fall back yet
    expect(h.live.mode).toBe("browser");
    h.live.speech();
    h.t.advance(LIVE_FALLBACK.graceMs - 1);
    expect(h.live.mode).toBe("browser");
    h.t.advance(1);
    expect(h.live.mode).toBe("server");
    expect(h.calls).toHaveLength(1); // the browser gave up during speech: a preview right away
    h.live.stop();
  });

  test("a rate-limit answer stops the previews quietly", async () => {
    const h = harness();
    h.browser.fail("network");
    h.live.add(new Blob(["a"]));
    h.live.speech();
    h.t.advance(LIVE_FALLBACK.firstMs);
    h.calls[0]!.answer({ error: "Too many requests (429)", code: "rate" });
    await flush();
    h.live.add(new Blob(["b"]));
    h.t.advance(LIVE_FALLBACK.everyMs * 5);
    expect([h.calls.length, h.reasons]).toEqual([1, []]);
    h.live.stop();
  });

  test("another refusal gives one reason line and stops", async () => {
    const h = harness();
    h.browser.fail("network");
    h.live.add(new Blob(["a"]));
    h.live.speech();
    h.t.advance(LIVE_FALLBACK.firstMs);
    h.calls[0]!.answer({ error: "No key", code: "no-key" });
    await flush();
    h.live.add(new Blob(["b"]));
    h.t.advance(LIVE_FALLBACK.everyMs * 3);
    expect(h.calls).toHaveLength(1);
    expect(h.reasons).toHaveLength(1);
    expect(h.live.mode).toBe("none");
    h.live.stop();
  });

  test("reset (the recorder started a new file after a long quiet) drops the old chunks", async () => {
    const h = harness();
    h.browser.fail("network");
    h.live.add(new Blob(["old"]));
    h.live.reset();
    h.live.add(new Blob(["new"]));
    h.live.speech();
    h.t.advance(LIVE_FALLBACK.firstMs);
    expect(await h.calls[0]!.clip.text()).toBe("new");
    h.live.stop();
  });
});

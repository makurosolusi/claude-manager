// uploadInParts against a fake server that follows the protocol of docs/plans/upload-resume-t2047.md, with a hand-run timer.
import { describe, expect, test } from "bun:test";
import { PART_BYTES, STALL_MS, uploadId, uploadInParts, type Part, type PartsDeps } from "../src/web/lib/upload.parts.ts";
import { uploadsBusy, whileUploading } from "../src/web/lib/uploads.busy.ts";

type Answer = { status: number; body: string };
/** What happens to one request instead of the server's normal answer. */
type Fault = (part: Part, serve: () => Answer) => Promise<Answer>;

const json = (status: number, body: unknown): Answer => ({ status, body: JSON.stringify(body) });
const lost: Fault = () => Promise.reject(new Error("network"));
const hang: Fault = () => new Promise(() => {});
const say = (status: number, body: unknown = {}): Fault => async () => json(status, body);

/** Lets the upload run until it needs the test: an answer, a timer or nothing. */
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

function rig(bytes: number, faults: Record<number, Fault> = {}) {
  let have = 0;
  const offsets: number[] = [];
  const tokens: string[] = [];
  const progress: number[] = [];
  const waiting: boolean[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const wakes = new Set<() => void>();
  let renewals = 0;
  const deps: PartsDeps = {
    send: (part) => {
      const offset = Number(part.url.split("=")[1]);
      const n = offsets.push(offset);
      tokens.push(part.token);
      const serve = (): Answer => {
        if (offset !== have) return json(409, { received: have });
        have += part.body.byteLength;
        part.onProgress(part.body.byteLength);
        return have >= bytes ? json(201, { id: "staged" }) : json(200, { received: have });
      };
      return faults[n]?.(part, serve) ?? Promise.resolve(serve());
    },
    later: (fn, ms) => {
      const timer = { fn, ms };
      timers.push(timer);
      return () => { const i = timers.indexOf(timer); if (i >= 0) timers.splice(i, 1); };
    },
    wake: (fn) => { wakes.add(fn); return () => { wakes.delete(fn); }; },
    renew: async () => `token-${++renewals + 1}`,
  };
  const stop = new AbortController();
  const start = () => uploadInParts(
    { file: new Blob([new Uint8Array(bytes)]), url: (o) => `u?offset=${o}`, token: "token-1", signal: stop.signal, onProgress: (p) => progress.push(p), onWaiting: (w) => waiting.push(w) },
    deps,
  );
  /** Runs the one timer that is waiting and says how long it was for. */
  const fire = async () => {
    const t = timers.shift()!;
    t.fn();
    await settle();
    return t.ms;
  };
  return { start, fire, stop, deps, offsets, tokens, progress, waiting, timers, wakes, have: () => have, setHave: (n: number) => { have = n; }, renewals: () => renewals };
}

const KB130 = 130 * 1024;

describe("uploadInParts", () => {
  test("a 130 KB file goes in three parts; progress says 100 only at the end", async () => {
    const r = rig(KB130);
    expect(await r.start()).toEqual({ id: "staged" });
    expect(r.offsets).toEqual([0, 65536, 131072]);
    expect(r.progress.at(-1)).toBe(100);
    expect(r.progress.slice(0, -1).every((p) => p < 100)).toBe(true);
    expect(r.waiting).toEqual([]);
    expect(r.timers).toEqual([]);
  });

  test("a file of one part or less is one request, an empty one too", async () => {
    for (const size of [0, 1, PART_BYTES]) {
      const r = rig(size);
      await r.start();
      expect(r.offsets).toEqual([0]);
    }
  });

  test("a lost part is waited out for 1 s and only it goes again", async () => {
    const r = rig(KB130, { 2: lost });
    const done = r.start();
    await settle();
    expect(r.waiting).toEqual([true]);
    expect(await r.fire()).toBe(1000);
    expect(await done).toEqual({ id: "staged" });
    expect(r.offsets).toEqual([0, 65536, 65536, 131072]);
    expect(r.waiting).toEqual([true, false]);
  });

  test("the waits grow to 15 s and start over after a part that got through", async () => {
    const r = rig(KB130, { 1: lost, 2: lost, 3: lost, 4: lost, 5: lost, 6: lost, 8: lost });
    const done = r.start();
    await settle();
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) waits.push(await r.fire());
    await done;
    expect(waits).toEqual([1000, 2000, 4000, 8000, 15_000, 15_000, 1000]);
  });

  for (const [received, offsets] of [[PART_BYTES, [0, 65536, 65536, 131072]], [0, [0, 65536, 0, 65536, 131072]]] as const) {
    test(`409 with ${received} goes on from there, at once or after a wait, and progress never goes down`, async () => {
      let r!: ReturnType<typeof rig>;
      r = rig(KB130, { 2: async () => { r.setHave(received); return json(409, { received }); } });
      const done = r.start();
      await settle();
      if (r.timers.length) await r.fire(); // the same offset again is not sent at once
      await done;
      expect(r.offsets).toEqual([...offsets]);
      expect(r.progress).toEqual([...r.progress].sort((a, b) => a - b));
    });
  }

  test("30 s without progress aborts the request and tries again", async () => {
    let cut: AbortSignal | undefined;
    const r = rig(KB130, { 2: (part) => { cut = part.signal; return new Promise(() => {}); } });
    const done = r.start();
    await settle();
    expect(await r.fire()).toBe(STALL_MS);
    expect(cut!.aborted).toBe(true);
    expect(r.waiting).toEqual([true]);
    await r.fire();
    expect(await done).toEqual({ id: "staged" });
  });

  for (const status of [502, 503, 504]) {
    test(`${status} is tried again`, async () => {
      const r = rig(100, { 1: say(status) });
      const done = r.start();
      await settle();
      await r.fire();
      expect(await done).toEqual({ id: "staged" });
      expect(r.offsets).toEqual([0, 0]);
    });
  }

  test("403 once loads the session again and goes on", async () => {
    const r = rig(KB130, { 2: say(403, { error: "invalid token" }) });
    expect(await r.start()).toEqual({ id: "staged" });
    expect(r.tokens).toEqual(["token-1", "token-1", "token-2", "token-2"]);
    expect(r.renewals()).toBe(1);
  });

  test("403 twice in a row fails with the server's sentence", async () => {
    const refuse = say(403, { error: "invalid token" });
    const r = rig(100, { 1: refuse, 2: refuse });
    await expect(r.start()).rejects.toThrow("invalid token");
    expect(r.offsets.length).toBe(2);
  });

  for (const status of [400, 413, 415, 500]) {
    test(`${status} fails at once with the server's sentence`, async () => {
      const r = rig(KB130, { 1: say(status, { error: "no room" }) });
      await expect(r.start()).rejects.toThrow("no room");
      expect(r.offsets).toEqual([0]);
      expect(r.timers).toEqual([]);
    });
  }

  test("an error page without a sentence says the status", async () => {
    const r = rig(100, { 1: async () => ({ status: 404, body: "<html>" }) });
    await expect(r.start()).rejects.toThrow("404");
  });

  for (const [name, fault] of [["waiting to try again", lost], ["sending", hang]] as const) {
    test(`aborted while ${name}: no more requests, nothing left running, not busy`, async () => {
      const r = rig(KB130, { 1: fault });
      const done = whileUploading(r.start());
      const failed = done.then(() => "resolved", () => "rejected");
      await settle();
      expect(uploadsBusy()).toBe(true);
      r.stop.abort();
      expect(await failed).toBe("rejected");
      await settle();
      expect(uploadsBusy()).toBe(false);
      expect(r.offsets).toEqual([0]);
      expect(r.timers).toEqual([]);
      expect(r.wakes.size).toBe(0);
    });
  }

  test("aborted before it starts: nothing is sent", async () => {
    const r = rig(100);
    r.stop.abort();
    await expect(r.start()).rejects.toThrow();
    expect(r.offsets).toEqual([]);
  });

  test("waking while waiting tries at once", async () => {
    const r = rig(100, { 1: lost });
    const done = r.start();
    await settle();
    for (const wake of [...r.wakes]) wake();
    expect(await done).toEqual({ id: "staged" });
    expect(r.timers).toEqual([]);
    expect(r.wakes.size).toBe(0);
  });

  test("the session cannot be read after a 403: waited out, not counted as a second refusal", async () => {
    const r = rig(100, { 1: say(403), 2: say(403) });
    let reads = 0;
    r.deps.renew = async () => { if (++reads === 1) throw new Error("offline"); return "token-2"; };
    const done = r.start();
    await settle();
    await r.fire();
    expect(await done).toEqual({ id: "staged" });
  });
});

test("every upload id is its own UUID", () => {
  const ids = [uploadId(), uploadId()];
  expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(ids[0]).not.toBe(ids[1]);
});

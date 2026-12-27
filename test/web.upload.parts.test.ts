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

describe("parts on the way, over all uploads", () => {
  /** A send that stays open until the test answers it. */
  const held = () => {
    const open: { resolve: (a: Answer) => void; reject: (e: Error) => void }[] = [];
    const fault: Fault = () => new Promise((resolve, reject) => { open.push({ resolve, reject }); });
    return { open, fault };
  };
  /** Both places are free when two new uploads send at once. */
  const bothPlacesFree = async () => {
    const two = [rig(100, { 1: hang }), rig(100, { 1: hang })];
    const done = two.map((r) => r.start().catch(() => {}));
    await settle();
    expect(two.map((r) => r.offsets.length)).toEqual([1, 1]);
    two.forEach((r) => r.stop.abort());
    await Promise.all(done);
  };

  test("10 files: never more than 2 requests open, taken in turns, all finish, none waits", async () => {
    let open = 0;
    let most = 0;
    const order: number[] = [];
    const rigs = Array.from({ length: 10 }, (_, i) => {
      const r = rig(KB130);
      const send = r.deps.send;
      r.deps.send = async (part) => {
        most = Math.max(most, ++open);
        order.push(i);
        await new Promise((res) => setImmediate(res));
        try { return await send(part); } finally { open--; }
      };
      return r;
    });
    expect(await Promise.all(rigs.map((r) => r.start()))).toEqual(rigs.map(() => ({ id: "staged" })));
    expect(most).toBe(2);
    expect(order.slice(0, 10)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(rigs.flatMap((r) => r.waiting)).toEqual([]);
  });

  test("a part's stall limit starts at its turn, and an abort in line leaves it at once", async () => {
    const h = held();
    const a = rig(100, { 1: h.fault });
    const b = rig(100, { 1: h.fault });
    const c = rig(100);
    const d = rig(100);
    const running = [a.start(), b.start()];
    const third = c.start().then(() => "resolved", () => "rejected");
    const fourth = d.start();
    await settle();
    expect([c.offsets, c.timers, d.offsets]).toEqual([[], [], []]);
    c.stop.abort();
    expect(await third).toBe("rejected");
    h.open[0]!.resolve(json(201, { id: "a" }));
    expect(await fourth).toEqual({ id: "staged" });
    expect(c.offsets).toEqual([]);
    h.open[1]!.resolve(json(201, { id: "b" }));
    await Promise.all(running);
    await bothPlacesFree();
  });

  for (const [name, fault] of [["is refused", say(500)], ["gets no answer", lost], ["throws", () => { throw new Error("boom"); }]] as const) {
    test(`a part that ${name} gives its place back`, async () => {
      const rigs = [rig(100, { 1: fault }), rig(100, { 1: fault })];
      const done = rigs.map((r) => r.start().catch(() => {}));
      await settle();
      await bothPlacesFree();
      rigs.forEach((r) => r.stop.abort());
      await Promise.all(done);
    });
  }

  test("a stalled part gives its place back, and the pause before the retry holds none", async () => {
    const rigs = [rig(100, { 1: hang }), rig(100, { 1: hang })];
    const done = rigs.map((r) => r.start().catch(() => {}));
    await settle();
    for (const r of rigs) await r.fire();
    await bothPlacesFree();
    rigs.forEach((r) => r.stop.abort());
    await Promise.all(done);
  });

  test("renewing the session holds no place", async () => {
    const rigs = [rig(100, { 1: say(403) }), rig(100, { 1: say(403) })];
    for (const r of rigs) r.deps.renew = () => new Promise(() => {});
    const done = rigs.map((r) => r.start().catch(() => {}));
    await settle();
    await bothPlacesFree();
    rigs.forEach((r) => r.stop.abort());
    await Promise.all(done);
  });
});

describe("a slow link and a stale session", () => {
  test("each stall halves the next part, each finished part doubles it again up to 64 KB", async () => {
    const sizes: number[] = [];
    const r = rig(KB130 * 2);
    const send = r.deps.send;
    r.deps.send = (part) => {
      sizes.push(part.body.byteLength / 1024);
      if (sizes.length > 2) return send(part);
      return new Promise(() => {});
    };
    const done = r.start();
    await settle();
    for (let i = 0; i < 4; i++) await r.fire(); // stall, pause, stall, pause
    expect(await done).toEqual({ id: "staged" });
    expect(sizes).toEqual([64, 32, 16, 32, 64, 64, 64, 20]);
    expect(r.offsets.slice(0, 3)).toEqual([0, 16 * 1024, 48 * 1024]); // the two stalled requests never reached the fake server
  });

  test("parts never go below 8 KB", async () => {
    const sizes: number[] = [];
    const r = rig(KB130);
    r.deps.send = (part) => { sizes.push(part.body.byteLength / 1024); return new Promise(() => {}); };
    const done = r.start().catch(() => {});
    await settle();
    for (let i = 0; i < 10; i++) await r.fire();
    expect(sizes).toEqual([64, 32, 16, 8, 8, 8]);
    r.stop.abort();
    await done;
  });

  test("an ordinary network error keeps the part size", async () => {
    const r = rig(KB130, { 1: lost });
    const done = r.start();
    await settle();
    await r.fire();
    await done;
    expect(r.offsets).toEqual([0, 0, 65536, 131072]);
  });

  for (const [name, between] of [["no answer", lost], ["a 502", say(502)]] as const) {
    test(`403, ${name}, 403: the session is renewed again and the upload finishes`, async () => {
      const r = rig(100, { 1: say(403), 2: between, 3: say(403) });
      const done = r.start();
      await settle();
      await r.fire();
      expect(await done).toEqual({ id: "staged" });
      expect(r.renewals()).toBe(2);
    });
  }
});

test("every upload id is its own UUID", () => {
  const ids = [uploadId(), uploadId()];
  expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(ids[0]).not.toBe(ids[1]);
});

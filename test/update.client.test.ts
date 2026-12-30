import { afterEach, describe, expect, test } from "bun:test";
import type { UpdateRunState } from "../src/update/update.progress.ts";
import { beginUpdate, dismissUpdate, finalNote, loadRun, mb, phaseText, pump, resetUpdateStore, updateStore, waitForVersion, WAIT_MS, type PumpDeps, type RunAnswer } from "../src/web/lib/update.client.ts";

const run = (o: Partial<UpdateRunState> = {}): UpdateRunState => ({ phase: "downloading", step: "x", done: 0, total: null, from: "3.0.0", to: "3.1.0", pid: 1, supervised: true, ...o });
const answer = (r: UpdateRunState | null): RunAnswer => ({ run: r, supervised: true, openShells: 2 });

function fakes(over: Partial<PumpDeps> = {}) {
  let t = 0;
  const calls = { reloads: 0, sleeps: 0 };
  const d: PumpDeps = {
    get: async () => answer(null), version: async () => "3.0.0",
    sleep: async (ms) => { calls.sleeps++; t += ms; }, now: () => t, reload: () => { calls.reloads++; }, ...over,
  };
  return { d, calls };
}

afterEach(resetUpdateStore);

describe("text", () => {
  test("download progress in megabytes, with and without a size", () => {
    expect(mb(1_048_576 * 2.5)).toBe("2.5");
    expect(phaseText(run({ done: 1_048_576, total: 4_194_304 }))).toBe("Downloading 1.0 of 4.0 MB");
    expect(phaseText(run({ done: 1_048_576 }))).toBe("Downloading 1.0 MB");
    expect(phaseText(run({ phase: "ready" }))).toContain("reloads");
  });

  test("closing notes: rolled back with the reason, failed, by hand; a running or done run has none", () => {
    expect(finalNote(run({ phase: "rolled-back", error: "no answer in 60 s" }))).toMatchObject({ tone: "warning", text: expect.stringContaining("3.0.0 is back. Reason: no answer in 60 s") });
    expect(finalNote(run({ phase: "failed", error: "disk full" }))?.text).toContain("disk full");
    expect(finalNote(run({ phase: "done-by-hand" }))?.text).toContain("restart it from its terminal");
    expect(finalNote(run({ phase: "done" }))).toBeNull();
    expect(finalNote(run())).toBeNull();
  });
});

describe("waitForVersion", () => {
  test("keeps polling through fetch errors and reloads when the new version answers", async () => {
    let n = 0;
    const { d, calls } = fakes({ version: async () => { n++; if (n < 3) throw new Error("down"); return n === 3 ? "3.0.0" : "3.1.0"; } });
    expect(await waitForVersion("3.1.0", d)).toBe(true);
    expect(n).toBe(4);
    expect(calls.reloads).toBe(1);
  });

  test("reloads anyway after the limit when the version never changes", async () => {
    const { d, calls } = fakes();
    expect(await waitForVersion("3.1.0", d)).toBe(false);
    expect(calls.reloads).toBe(1);
    expect(calls.sleeps).toBeGreaterThanOrEqual(WAIT_MS / 1000 - 1);
  });
});

describe("following a run", () => {
  test("a run found open on load is followed to ready, then the page waits for the version and reloads", async () => {
    const seq = [run({ phase: "downloading" }), run({ phase: "restarting" }), run({ phase: "ready" })];
    let i = 0;
    const { d, calls } = fakes({ get: async () => answer(seq[Math.min(i++, seq.length - 1)] ?? null), version: async () => "3.1.0" });
    await loadRun(d);
    expect(updateStore().openShells).toBe(2);
    expect(updateStore().run?.phase).toBe("ready");
    expect(calls.reloads).toBe(1);
  });

  test("a final run found on load is not watched (no stale note, no reload)", async () => {
    const { d, calls } = fakes({ get: async () => answer(run({ phase: "rolled-back" })) });
    await loadRun(d);
    expect(updateStore().watching).toBe(false);
    expect(calls.reloads).toBe(0);
  });

  test("fetch errors while the dashboard restarts are tolerated; a dashboard that never returns ends with a message", async () => {
    let first = true;
    const { d } = fakes({ get: async () => { if (first) { first = false; return answer(run({ phase: "restarting" })); } throw new Error("connection refused"); } });
    await loadRun(d);
    expect(updateStore().error).toContain("did not come back");
    expect(updateStore().watching).toBe(false);
  });

  test("a run that ends rolled back stops the polling, keeps watching for its note and never reloads", async () => {
    const seq = [run({ phase: "rolling-back" }), run({ phase: "rolled-back", error: "no answer" })];
    let i = 0;
    const { d, calls } = fakes({ get: async () => answer(seq[Math.min(i++, seq.length - 1)] ?? null) });
    await loadRun(d);
    expect(updateStore().run?.phase).toBe("rolled-back");
    expect(updateStore().watching).toBe(true);
    expect(calls.reloads).toBe(0);
    await pump(d); // no second loop while nothing runs: returns at once
  });
});

describe("pressing Update and Continue", () => {
  test("a double press sends one POST", async () => {
    const real = globalThis.fetch;
    const posts: unknown[] = [];
    globalThis.fetch = (async (_path: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return Response.json({ run: run({ phase: "rolled-back" }) });
      }
      return Response.json({ token: "t", version: "3.0.0" });
    }) as typeof fetch;
    try {
      const { d } = fakes({ get: async () => answer(run({ phase: "rolled-back" })) });
      await Promise.all([beginUpdate({ to: "previous" }, true, d), beginUpdate({ to: "previous" }, true, d)]);
      expect(posts).toEqual([{ to: "previous" }]);
      expect(updateStore().own).toBe(true);
    } finally {
      globalThis.fetch = real;
    }
  });

  /** Presses Update twice against a server that answers 409; returns how many POSTs went out. */
  async function refused(d: PumpDeps): Promise<number> {
    const real = globalThis.fetch;
    let posts = 0;
    globalThis.fetch = (async (_path: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json({ token: "t", version: "3.0.0" }); // test-only token
      posts++;
      return Response.json({ error: "an update is already running" }, { status: 409 });
    }) as typeof fetch;
    try {
      await Promise.all([beginUpdate({}, true, d), beginUpdate({}, true, d)]);
      return posts;
    } finally {
      globalThis.fetch = real;
    }
  }

  test("refused with 409 while a run is active: that run is followed like one started here", async () => {
    const seq = [run(), run(), run({ phase: "rolled-back" })]; // the read after the 409, then the follow
    let i = 0;
    const during: unknown[] = [];
    const { d } = fakes({ get: async () => answer(seq[Math.min(i++, seq.length - 1)] ?? null), sleep: async () => void during.push(updateStore()) });
    expect(await refused(d)).toBe(1);
    expect(during[0]).toMatchObject({ run: { phase: "downloading" }, watching: true, own: true, starting: false, error: null, openShells: 2 });
    expect(updateStore().run?.phase).toBe("rolled-back");
  });

  test("refused with 409 and no active run, or an unreadable one: the server's sentence", async () => {
    const reads: PumpDeps["get"][] = [async () => answer(null), async () => answer(run({ phase: "done" })), async () => { throw new Error("down"); }];
    for (const get of reads) {
      resetUpdateStore();
      await refused(fakes({ get }).d);
      expect(updateStore()).toMatchObject({ error: "an update is already running", starting: false, watching: false, run: null });
    }
  });

  test("a going back by itself is remembered after Continue, like a failed run", async () => {
    const { d } = fakes({ get: async () => answer(run({ kind: "back", crashed: true, phase: "done", pid: 7 })) });
    await loadRun(d);
    expect(updateStore().run?.crashed).toBe(true);
    dismissUpdate();
    await loadRun(d);
    expect(updateStore().run).toBeNull();
  });

  test("Continue on a run that did not work keeps it away, also when read again", async () => {
    const { d } = fakes({ get: async () => answer(run({ phase: "rolled-back" })) });
    await loadRun(d);
    expect(updateStore().run?.phase).toBe("rolled-back");
    dismissUpdate();
    await loadRun(d);
    expect(updateStore().run).toBeNull();
  });
});

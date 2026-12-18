import { describe, expect, test } from "bun:test";
import { createAutosave, type SaveState } from "../src/web/lib/notes.autosave.ts";

// test-only: a clock the test turns by hand, and a save that records what it was sent.
function rig(saveImpl?: (patch: object, etag: string, n: number) => Promise<{ etag: string }>) {
  const timers: (() => void)[] = [];
  const calls: { patch: object; etag: string }[] = [];
  const states: SaveState[] = [];
  const auto = createAutosave("e0", {
    save: async (patch, etag) => { calls.push({ patch, etag }); return saveImpl ? saveImpl(patch, etag, calls.length) : { etag: `e${calls.length}` }; },
    isConflict: (e) => (e as Error).message === "409",
    onState: (s) => states.push(s),
    anyVersion: "*",
    setTimer: (fn) => timers.push(fn),
    clearTimer: (t) => { timers[(t as number) - 1] = () => undefined; },
  });
  const fire = async () => { timers.splice(0).forEach((f) => f()); await Bun.sleep(0); };
  return { auto, calls, states, fire };
}

describe("note autosave", () => {
  test("several edits in one pause become one save, with the etag that was read", async () => {
    const r = rig();
    r.auto.edit({ body: "a" });
    r.auto.edit({ body: "ab" });
    r.auto.edit({ title: "T" });
    expect(r.calls).toEqual([]);
    expect(r.auto.state()).toBe("dirty");
    await r.fire();
    expect(r.calls).toEqual([{ patch: { body: "ab", title: "T" }, etag: "e0" }]);
    expect(r.states).toEqual(["dirty", "saving", "saved"]);
  });

  test("the next save carries the etag the last one returned", async () => {
    const r = rig();
    r.auto.edit({ body: "one" });
    await r.fire();
    r.auto.edit({ body: "two" });
    await r.fire();
    expect(r.calls.map((c) => c.etag)).toEqual(["e0", "e1"]);
  });

  test("a 409 stops saving and keeps the edits until Keep mine, which sends If-Match *", async () => {
    let fail = true;
    const r = rig(async (_p, _e, n) => { if (fail) throw new Error("409"); return { etag: `e${n}` }; });
    r.auto.edit({ body: "mine" });
    await r.fire();
    expect(r.auto.state()).toBe("conflict");
    r.auto.edit({ body: "mine, more" });
    await r.fire();
    expect(r.calls).toHaveLength(1); // no retry while the conflict waits
    fail = false;
    await r.auto.keepMine();
    expect(r.calls[1]).toEqual({ patch: { body: "mine, more" }, etag: "*" });
    expect(r.auto.state()).toBe("saved");
  });

  test("taking the version on disk (reset) drops the pending edits and uses the new etag", async () => {
    const r = rig(async () => { throw new Error("409"); });
    r.auto.edit({ body: "mine" });
    await r.fire();
    r.auto.reset("disk");
    expect(r.auto.state()).toBe("saved");
    await r.auto.keepMine();
    expect(r.calls).toHaveLength(1); // nothing left to send
  });

  test("another failure shows an error and the next edit saves again", async () => {
    let n = 0;
    const r = rig(async (_p, _e, count) => { if (++n === 1) throw new Error("disk full"); return { etag: `e${count}` }; });
    r.auto.edit({ body: "x" });
    await r.fire();
    expect(r.auto.state()).toBe("error");
    r.auto.edit({ body: "xy" });
    await r.fire();
    expect(r.calls[1]).toEqual({ patch: { body: "xy" }, etag: "e0" });
    expect(r.auto.state()).toBe("saved");
  });

  test("flush saves at once, without waiting for the pause", async () => {
    const r = rig();
    r.auto.edit({ body: "now" });
    await r.auto.flush();
    expect(r.calls).toEqual([{ patch: { body: "now" }, etag: "e0" }]);
  });
});

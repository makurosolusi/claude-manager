import { describe, expect, test } from "bun:test";
import { type AutoMarker, emptyMarker, WAIT_NOTICE_MS } from "../src/update/update.auto.ts";
import { updateNoticeTick, type NoticeDeps } from "../src/update/update.notice.ts";
import type { UpdateRunState } from "../src/update/update.progress.ts";

const run = (p: Partial<UpdateRunState>): UpdateRunState => ({ phase: "done", step: "", done: 0, total: null, from: "3.28.1", to: "3.29.0", pid: 77, supervised: true, ...p });

function setup(marker: AutoMarker, state: UpdateRunState | null, now = 1_000_000) {
  let m = marker;
  const notices: [string, string][] = [];
  const alerts: [string, string][] = [];
  const logs: string[] = [];
  const deps: NoticeDeps = {
    readRun: () => state, readMarker: () => m, writeMarker: (x) => { m = x; },
    notice: (c, t) => notices.push([c, t]), ownerAlert: (a, b) => alerts.push([a, b]), log: (l) => logs.push(l), now: () => now,
  };
  return { deps, notices, alerts, logs, marker: () => m };
}
const ours: AutoMarker = { ...emptyMarker(), version: "3.29.0", pid: 77, startedAt: 1 };

describe("updateNoticeTick", () => {
  test("done: one Indonesian notice and alert, announced once", () => {
    const t = setup(ours, run({}));
    updateNoticeTick(t.deps);
    updateNoticeTick(t.deps);
    expect(t.notices).toEqual([["update:3.29.0", "Pembaruan selesai: sekarang v3.29.0 (dari v3.28.1). Chat tetap berjalan."]]);
    expect(t.alerts).toHaveLength(1);
    expect(t.marker().announced).toBe(true);
    expect(t.marker().failed ?? []).toEqual([]);
  });
  test("a refused alert is not marked as told and is sent again; the failed version is kept once", () => {
    for (const [mk, st, key] of [[ours, run({ phase: "rolled-back" }), "announced"], [{ ...emptyMarker(), waitingSince: 0, waitingVersion: "3.29.0" }, null, "waitNotified"]] as const) {
      const t = setup(mk, st, WAIT_NOTICE_MS + 1);
      let tries = 0;
      const deps: NoticeDeps = { ...t.deps, ownerAlert: () => (tries++, "refused") };
      updateNoticeTick(deps);
      updateNoticeTick(deps);
      expect(tries).toBe(2);
      expect(t.marker()[key]).toBeFalsy();
      if (st) expect(t.marker().failed).toEqual(["3.29.0"]);
    }
  });
  test("rolled back: says so and records the version as failed", () => {
    const t = setup(ours, run({ phase: "rolled-back" }));
    updateNoticeTick(t.deps);
    expect(t.notices[0]![1]).toBe("Pembaruan ke v3.29.0 gagal, kembali ke v3.28.1. Dicoba lagi di versi berikutnya.");
    expect(t.marker().failed).toEqual(["3.29.0"]);
  });
  test("failed before the swap (no network): not held back, told once; a later try says nothing again", () => {
    const t = setup(ours, run({ phase: "failed", to: null }));
    updateNoticeTick(t.deps);
    expect(t.notices).toEqual([["update:3.29.0", "Pembaruan ke v3.29.0 belum berhasil: tidak ada yang berubah. Akan dicoba lagi."]]);
    expect(t.marker()).toMatchObject({ announced: true, failTold: "3.29.0" });
    expect(t.marker().failed ?? []).toEqual([]);
    t.deps.writeMarker({ ...t.marker(), announced: false }); // the next tick started the same version again, and it failed again
    updateNoticeTick(t.deps);
    expect(t.alerts).toHaveLength(1);
    expect(t.marker().announced).toBe(true);
  });
  test("failed after the swap (the run held it back): says the old one is not back", () => {
    const t = setup({ ...ours, failed: ["3.29.0"] }, run({ phase: "failed" }));
    updateNoticeTick(t.deps);
    expect(t.notices[0]![1]).toBe("Pembaruan ke v3.29.0 gagal dan v3.28.1 belum bisa dipasang kembali.");
    expect(t.marker().failed).toEqual(["3.29.0"]);
  });
  test("a run still going, or one that is not ours, says nothing", () => {
    for (const [mk, st] of [[ours, run({ phase: "downloading" })], [ours, run({ pid: 5 })], [emptyMarker(), run({})]] as const) {
      const t = setup(mk, st);
      updateNoticeTick(t.deps);
      expect(t.notices).toHaveLength(0);
    }
  });
  test("a release waiting more than 72 h is announced once", () => {
    const waiting: AutoMarker = { ...emptyMarker(), waitingSince: 0, waitingVersion: "3.29.0" };
    const early = setup(waiting, null, WAIT_NOTICE_MS - 1);
    updateNoticeTick(early.deps);
    expect(early.notices).toHaveLength(0);
    const late = setup(waiting, null, WAIT_NOTICE_MS + 1);
    updateNoticeTick(late.deps);
    updateNoticeTick(late.deps);
    expect(late.notices).toEqual([["update:wait:3.29.0", "v3.29.0 siap dipasang; menunggu terminal di dashboard ditutup."]]);
    expect(late.alerts).toHaveLength(1);
  });
  test("a failing read is logged, not thrown", () => {
    const t = setup(ours, null);
    t.deps.readRun = () => { throw new Error("disk gone"); };
    updateNoticeTick(t.deps);
    expect(t.logs[0]).toContain("disk gone");
  });
});

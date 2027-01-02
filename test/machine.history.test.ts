import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { BUCKET_MS, HISTORY_MS, historyPath, readHistory, sampleLoad } from "../src/machine/load.history.ts";
import { appendDecision } from "../src/policy/decisions.log.ts";
import { machineModule } from "../src/server/machine.api.ts";
import { machineHistory } from "../src/server/machine.history.ts";
import type { MachineHistory, SystemView } from "../src/server/machine.types.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = Math.floor(Date.parse("2026-12-20T12:00:00.000Z") / BUCKET_MS) * BUCKET_MS;
const MINUTE = 60_000;
const DAY = 86_400_000;

const sys = (availableBytes: number | null, load: number, freeBytes: number, platform: SystemView["platform"] = "darwin"): SystemView => ({
  platform, cpus: 4, load: [load, 0, 0],
  mem: { totalBytes: 1000, availableBytes, pressure: "normal", swapUsedBytes: null, swapTotalBytes: null },
  disks: [{ mount: "/x", totalBytes: 9999, freeBytes: 1, roots: ["temp"] }, { mount: "~", totalBytes: 9999, freeBytes, roots: ["home"] }],
  sampledAt: "", errors: [],
});
const sample = (now: number, view: SystemView) => sampleLoad(now, { system: async () => view });

describe("load history", () => {
  test("a bucket keeps its worst moment; gaps stay gaps; unreadable is null", async () => {
    await sample(NOW, sys(500, 1, 800));
    await sample(NOW + MINUTE, sys(200, 0.5, 900));
    await sample(NOW + 2 * MINUTE, sys(700, 3, 600));
    await sample(NOW + 3 * BUCKET_MS, sys(null, 1, 700, "other"));
    expect(readHistory(NOW + 3 * BUCKET_MS)).toEqual([
      { at: NOW, memUsedPct: 80, loadPct: 75, diskFreeBytes: 600 },
      { at: NOW + 3 * BUCKET_MS, memUsedPct: null, loadPct: null, diskFreeBytes: 700 },
    ]);
  });

  test("the processor's real use is kept where it was read, not the queue", async () => {
    await sample(NOW, { ...sys(500, 4, 800), cpuPct: 31 });
    expect(readHistory(NOW)[0]!.loadPct).toBe(31);
  });

  test("only the last 24 h are kept, at most 288 points", async () => {
    const points = Array.from({ length: 400 }, (_, i) => ({ at: NOW - (i + 1) * BUCKET_MS, memUsedPct: 1, loadPct: 1, diskFreeBytes: 1 }));
    mkdirSync(dirname(historyPath()), { recursive: true });
    writeFileSync(historyPath(), JSON.stringify({ points }));
    await sample(NOW, sys(500, 1, 800));
    const kept = readHistory(NOW);
    expect(kept.length).toBe(288);
    expect(kept[0]!.at).toBe(NOW - HISTORY_MS + BUCKET_MS);
    expect(kept.at(-1)!.at).toBe(NOW);
  });

  test("a corrupt file starts again", async () => {
    mkdirSync(dirname(historyPath()), { recursive: true });
    writeFileSync(historyPath(), "{ half");
    expect(readHistory(NOW)).toEqual([]);
    await sample(NOW, sys(500, 1, 800));
    expect(readHistory(NOW).length).toBe(1);
  });
});

const tidy = (at: number, reason: string, summary = "autopilot cleaned") =>
  appendDecision({ project: "(global)", worker: "autopilot", decision: "did-it-myself", summary, reason, riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" } }, new Date(at));

describe("GET /api/machine/history", () => {
  test("tidied holds the figures of the newest run of the last 7 days that moved leftovers", () => {
    expect(machineHistory(NOW).tidied).toBeNull();
    tidy(NOW - 8 * DAY, "9 leftover entries to trash (9 MB)");
    expect(machineHistory(NOW).tidied).toBeNull();
    tidy(NOW - 2 * DAY, "3 old backups to trash, 12 leftover entries to trash (1.2 GB), 2 old event cursors");
    tidy(NOW - DAY, "removed 1 agent worktrees (4 MB), 3 old backups to trash");
    tidy(NOW - MINUTE, "5 leftover entries to trash (1 MB)", "autopilot driven");
    expect(machineHistory(NOW).tidied).toEqual({ at: new Date(NOW - 2 * DAY).toISOString(), moved: 12, size: "1.2 GB" });
  });

  test("the route answers in read-only and hides the line in privacy mode", async () => {
    tidy(Date.now() - MINUTE, "3 leftover entries to trash (340 MB)");
    await sample(Date.now(), sys(500, 1, 800));
    const get = async () => (await (await machineModule.read(new Database(":memory:"), new URL("http://x/api/machine/history")))!.json()) as MachineHistory;
    const shown = await get();
    expect(shown.points.length).toBe(1);
    expect(shown.tidied).toMatchObject({ moved: 3, size: "340 MB" });
    setPrivacy(true);
    try {
      expect((await get()).tidied).toBeNull();
    } finally {
      setPrivacy(false);
    }
  });
});

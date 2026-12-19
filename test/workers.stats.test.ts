import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWorkersStats } from "../src/commands/workers.stats.ts";
import { hostRoleStats, rangeText, roleStats, runDurations } from "../src/host/workers.stats.ts";
import type { LedgerLine } from "../src/host/workers.ledger.ts";

const NOW = Date.parse("2026-12-19T12:00:00Z");
const MIN = 60_000;
const at = (min: number) => new Date(NOW - min * MIN).toISOString();
const run = (id: string, type: string, startMin: number, lenMin: number): LedgerLine[] => [
  { ts: at(startMin), ev: "subagent_start", agent_id: id, agent_type: type },
  { ts: at(startMin - lenMin), ev: "subagent_stop", agent_id: id, agent_type: type },
];

describe("workers stats", () => {
  test("median and p90 per role from start/stop pairs", () => {
    const lines = [3, 4, 5, 6, 20].flatMap((len, i) => run(`a${i}`, "coder", 100 - i * 10, len));
    const [s] = roleStats(runDurations(lines, NOW));
    expect(s).toEqual({ role: "coder", runs: 5, medianMs: 5 * MIN, p90Ms: 20 * MIN });
    expect(rangeText(s!)).toBe("median 5 min, p90 20 min");
  });

  test("ignores runs older than 14 days, unfinished runs and stops without a start", () => {
    const old = run("old", "coder", 15 * 24 * 60, 5);
    const open: LedgerLine[] = [{ ts: at(10), ev: "subagent_start", agent_id: "o", agent_type: "coder" }];
    const orphan: LedgerLine[] = [{ ts: at(5), ev: "subagent_stop", agent_id: "x", agent_type: "coder" }];
    expect(runDurations([...old, ...open, ...orphan], NOW).size).toBe(0);
  });

  test("reads every ledger in the dir and the CLI prints a range or says no data", () => {
    const dir = mkdtempSync(join(tmpdir(), "wstats-"));
    try {
      expect(hostRoleStats(NOW, join(dir, "missing"))).toEqual([]);
      const out: string[] = [];
      runWorkersStats([], { out: (t) => out.push(t), now: NOW, dir });
      expect(out[0]).toContain("no data");
      writeFileSync(join(dir, "m1.jsonl"), [...run("a", "coder", 30, 3), ...run("b", "verifier", 20, 1)].map((l) => JSON.stringify(l)).join("\n") + "\nnot json\n");
      writeFileSync(join(dir, "m2.jsonl"), run("c", "coder", 10, 8).map((l) => JSON.stringify(l)).join("\n") + "\n");
      out.length = 0;
      runWorkersStats([], { out: (t) => out.push(t), now: NOW, dir });
      expect(out).toEqual(["coder: median 3 min, p90 8 min (2 runs)", "verifier: median 1 min, p90 1 min (1 runs)"]);
      out.length = 0;
      runWorkersStats(["--json"], { out: (t) => out.push(t), now: NOW, dir });
      expect(JSON.parse(out[0]!)[0]).toMatchObject({ role: "coder", runs: 2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

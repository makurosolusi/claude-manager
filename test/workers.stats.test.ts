import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWorkersStats } from "../src/commands/workers.stats.ts";
import { appendTrack } from "../src/verify/verify.track.ts";
import type { TrackLine } from "../src/verify/verify.types.ts";
import { hostRoleStats, rangeText, roleStats, trackStats, trackText } from "../src/workers/workers.stats.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = Date.parse("2026-12-19T12:00:00Z");
const MIN = 60_000;

/** Writes one subagent transcript that started `startMin` minutes ago and was last written `lenMin` minutes later. */
function agent(root: string, id: string, type: string, startMin: number, lenMin: number, cwd = "/p/app", finished = true) {
  const dir = join(root, "-p-app", "sess1", "subagents");
  mkdirSync(dir, { recursive: true });
  const first = { type: "user", timestamp: new Date(NOW - startMin * MIN).toISOString(), cwd, message: { content: "x".repeat(5000) } };
  writeFileSync(join(dir, `agent-${id}.jsonl`), JSON.stringify(first) + '\n{"type":"assistant"}\n');
  writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify({ agentType: type, finished }));
  const end = new Date(NOW - (startMin - lenMin) * MIN);
  utimesSync(join(dir, `agent-${id}.jsonl`), end, end);
}

const withRoot = (fn: (root: string) => void) => {
  const root = mkdtempSync(join(tmpdir(), "wstats-"));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

describe("workers stats", () => {
  test("median and p90 per role from transcript start and last write", () =>
    withRoot((root) => {
      [3, 4, 5, 6, 20].forEach((len, i) => agent(root, `c${i}`, "coder", 100 - i * 10, len));
      const [s] = hostRoleStats({ now: NOW, root });
      expect(s).toEqual({ role: "coder", runs: 5, medianMs: 5 * MIN, p90Ms: 20 * MIN });
      expect(rangeText(s!)).toBe("median 5 min, p90 20 min");
    }));

  test("ignores runs older than 14 days, unfinished runs and other projects", () =>
    withRoot((root) => {
      agent(root, "old", "coder", 15 * 24 * 60, 5);
      agent(root, "run", "coder", 30, 5, "/p/app", false);
      agent(root, "other", "coder", 30, 5, "/q/other");
      agent(root, "ok", "coder", 30, 7, "/p/app/.claude/worktrees/w1");
      expect(hostRoleStats({ now: NOW, root, project: "/p/app" })).toEqual([{ role: "coder", runs: 1, medianMs: 7 * MIN, p90Ms: 7 * MIN }]);
      expect(hostRoleStats({ now: NOW, root })[0]!.runs).toBe(2);
    }));

  test("CLI prints a range per role, json, or says no data; a broken run is logged and skipped", () =>
    withRoot((root) => {
      const out: string[] = [];
      expect(hostRoleStats({ now: NOW, root: join(root, "missing") })).toEqual([]);
      runWorkersStats([], { out: (t) => out.push(t), now: NOW, root });
      expect(out[0]).toContain("no data");
      agent(root, "a", "coder", 30, 3);
      agent(root, "b", "coder", 20, 8);
      agent(root, "c", "reviewer", 20, 1);
      writeFileSync(join(root, "-p-app", "sess1", "subagents", "agent-bad.jsonl"), "not json\n");
      const logs: string[] = [];
      hostRoleStats({ now: NOW, root, log: (l) => logs.push(l) });
      expect(logs[0]).toContain("agent-bad.jsonl skipped");
      out.length = 0;
      runWorkersStats([], { out: (t) => out.push(t), now: NOW, root });
      expect(out).toEqual(["coder: median 3 min, p90 8 min (2 runs)", "reviewer: median 1 min, p90 1 min (1 runs)"]);
      out.length = 0;
      runWorkersStats(["--json", "--project", "/p/app"], { out: (t) => out.push(t), now: NOW, root });
      expect(JSON.parse(out[0]!).runs[0]).toMatchObject({ role: "coder", runs: 2 });
      expect(JSON.parse(out[0]!).track).toEqual([]);
      expect(roleStats(new Map())).toEqual([]);
    }));
});

describe("workers stats: report accuracy", () => {
  const line = (i: number, role: string, model: string, o: Partial<TrackLine> = {}): TrackLine => ({ at: new Date(NOW + i).toISOString(), role, model, rid: `r-${role}-${model}-${i}`, briefHash: "0", outcome: "ok", source: "claims", ...o });

  test("accuracy per role and model family; too few reports are not rated; status lines do not count", () => {
    const lines = [
      ...Array.from({ length: 10 }, (_, i) => line(i, "coder", "claude-sonnet-5-5", { outcome: i < 2 ? "wrong" : "ok" })),
      line(20, "coder", "claude-opus-5-5"),
      line(21, "coder", "claude-opus-5-5", { rid: "r-st", source: "status" }),
      line(22, "writer", "x", { source: "status" }),
    ];
    expect(trackStats(lines)).toEqual([
      { role: "coder", model: "sonnet", level: "mid", acc: 0.8, n: 10 },
      { role: "coder", model: "opus", level: "new", acc: null, n: 1 },
    ]);
    expect(trackText(trackStats(lines)[0]!)).toBe("coder sonnet: 80% right of 10 reports (mid)");
    expect(trackText(trackStats(lines)[1]!)).toBe("coder opus: 1 reports, too few to rate");
  });

  test("the CLI prints the accuracy rows from the real track, text and json", () =>
    withRoot((root) => {
      for (let i = 0; i < 10; i++) appendTrack(line(i, "coder", "claude-sonnet-5-5"));
      const out: string[] = [];
      runWorkersStats([], { out: (t) => out.push(t), now: NOW, root });
      expect(out.slice(1)).toEqual([expect.stringContaining("Report accuracy"), "  coder sonnet: 100% right of 10 reports (high)"]);
      out.length = 0;
      runWorkersStats(["--json"], { out: (t) => out.push(t), now: NOW, root });
      expect(JSON.parse(out[0]!).track).toEqual([{ role: "coder", model: "sonnet", level: "high", acc: 1, n: 10 }]);
    }));
});

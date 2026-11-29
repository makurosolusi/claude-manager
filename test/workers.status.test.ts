import { describe, expect, test } from "bun:test";
import { existsSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { runWorkers } from "../src/commands/workers.command.ts";
import { runWorkersStatus } from "../src/commands/workers.status.ts";
import { writeBeat, type Beat } from "../src/policy/heartbeat.ts";
import { isHostControl } from "../src/policy/policy.bash.host.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = Date.parse("2026-11-29T10:00:00Z"); // test-only
const MIN = 60_000;
const beat = (o: Partial<Beat>): Beat => ({ v: 1, ts: NOW, ev: "tool", type: "coder", ...o });
const run = (args: string[], cwd = "/work/a") => {
  const out: string[] = [];
  const code = runWorkersStatus(args, { out: (t) => void out.push(t), cwd, now: NOW });
  return { code, text: out.join("\n") };
};
function seed() {
  writeBeat("sess-a", "ag1", beat({ ts: NOW - 30_000, tool: "Edit", cwd: "/work/a" }));
  writeBeat("sess-a", "ag2", beat({ ts: NOW - 10 * MIN, type: "reviewer", tool: "Read", cwd: "/work/a" }));
  writeBeat("sess-a", "ag3", beat({ ts: NOW - MIN, ev: "stop", cwd: "/work/a" }));
  writeBeat("sess-a", "ag4", beat({ ts: NOW - 7 * 3600_000, tool: "Read", cwd: "/work/a" }));
  writeBeat("sess-b", "ag9", beat({ cwd: "/work/other" }));
}

describe("workers status", () => {
  test("is read-only: an old session dir is never swept", () => {
    writeBeat("sess-old", "ag1", beat({ cwd: "/work/a" }));
    const dir = join(process.env.CLAUDE_MANAGER_HOME!, "heartbeat", "sess-old");
    const t = (NOW - 3 * 24 * 3600_000) / 1000;
    utimesSync(join(dir, "ag1.json"), t, t);
    utimesSync(dir, t, t);
    runWorkersStatus([], { out: () => {}, cwd: "/work/a", now: NOW });
    expect(existsSync(dir)).toBe(true);
  });
  test("text table of the sessions in this directory", () => {
    seed();
    const { code, text } = run([]);
    const lines = text.split("\n");
    expect(code).toBe(0);
    expect(lines[0]).toMatch(/^WORKER\s+TYPE\s+STATE\s+IDLE\s+LASTTOOL$/);
    expect(text).toMatch(/ag1\s+coder\s+working\s+30s\s+Edit/);
    expect(text).toMatch(/ag2\s+reviewer\s+stalled\s+10m\s+Read/);
    expect(text).toMatch(/ag3\s+coder\s+done\s+1m\s+-/);
    expect(text).toMatch(/ag4\s+coder\s+ended\s+420m\s+Read/);
    expect(text).not.toContain("ag9");
  });
  test("--json is an array of rows; --session picks a session whatever its cwd", () => {
    seed();
    const rows = JSON.parse(run(["--json"]).text) as { id: string; type: string; state: string; idleMs: number; lastTool: string | null }[];
    expect(rows.map((r) => r.id).sort()).toEqual(["ag1", "ag2", "ag3", "ag4"]);
    expect(rows.find((r) => r.id === "ag1")).toEqual({ id: "ag1", type: "coder", state: "working", idleMs: 30_000, lastTool: "Edit" });
    expect(JSON.parse(run(["--session", "sess-b", "--json"], "/elsewhere").text).map((r: { id: string }) => r.id)).toEqual(["ag9"]);
  });
  test("no beats prints a note and exits 0; the command file delegates without the host", async () => {
    expect(run([]).text).toBe("no workers");
    seed();
    const out: string[] = [];
    const ensure = async () => { throw new Error("host must not be needed"); };
    expect(await runWorkers(["status", "--session", "sess-a", "--json"], { out: (t) => void out.push(t), ensure })).toBe(0);
    expect(JSON.parse(out[0]!)).toHaveLength(4);
  });
});

describe("allowlist", () => {
  test("workers status is read-only, with --json, --session and an id", () => {
    for (const c of ["workers status", "workers status --json", "workers status --session abc-123", "workers status --session abc-123 --json"]) {
      expect(isHostControl(`claude-manager ${c}`)).toBe(false);
    }
  });
  test("workers stop and every other workers subcommand stay control", () => {
    for (const c of ["workers stop m1 t1", "workers pause m1 t1", "workers status --force", "workers status extra", "workers status --session", "workers status --session a b"]) {
      expect(isHostControl(`claude-manager ${c}`)).toBe(true);
    }
  });
});

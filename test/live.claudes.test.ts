import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { liveClaudes, liveStatus, OPEN_TURN_MAX_MS, sessionArgs, WORKING_WINDOW_MS, type LiveInputs, type RegistryEntry } from "../src/managers/live.claudes.ts";
import { lastActivityOf, newestSession, projectDirOf, readRegistry, scanLiveClaudes, settingsAgent } from "../src/managers/live.claudes.scan.ts";
import { outsideSessions } from "../src/managers/outside.sessions.ts";
import type { PsRow } from "../src/machine/process.scan.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const NOW = Date.parse("2026-12-02T17:00:00Z");
const S = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`; // test-only session ids
const ps = (pid: number, command: string, ageSec = 3600, over: Partial<PsRow> = {}): PsRow => ({ pid, ppid: 1, uid: 501, ageSec, rssKb: 1, cpu: 0, stat: "S+", tty: "ttys001", command, ...over });
const reg = (pid: number, n: number, over: Partial<RegistryEntry> = {}): RegistryEntry => ({ pid, sessionId: S(n), cwd: `/w/p${n}`, startedAt: NOW - 3600_000, status: "idle", statusUpdatedAt: NOW - 3600_000, ...over });

function inputs(over: Partial<LiveInputs> = {}): LiveInputs {
  return { procs: [], registry: [], now: NOW, cwdOf: () => null, lastActivity: () => null, newestSession: () => null, settingsAgent: () => null, ...over };
}

describe("liveClaudes: one row per running claude process", () => {
  test("an envman wrapper is not counted; its claude child is, with --agent from argv", () => {
    const rows = liveClaudes(inputs({
      procs: [ps(9772, "envman -e claude:malik-opus -- claude --agent manager"), ps(9779, "claude --agent manager", 3600, { ppid: 9772 })],
      registry: [reg(9779, 1, { agent: undefined })],
    }));
    expect(rows.map((r) => [r.pid, r.sessionId, r.agent])).toEqual([[9779, S(1), "manager"]]);
  });

  test("print mode, subcommands, zombies and non-claude processes are left out", () => {
    const rows = liveClaudes(inputs({
      procs: [ps(1, "claude -p hi"), ps(2, "claude agents --json"), ps(3, "claude --agent manager", 60, { stat: "Z" }), ps(4, "bun claude.ts"), ps(5, "claude mcp serve"), ps(6, "claude auth login"), ps(7, "claude logs ab12")],
      registry: [reg(1, 1), reg(2, 2), reg(3, 3), reg(4, 4), reg(5, 5), reg(6, 6), reg(7, 7)],
    }));
    expect(rows).toEqual([]);
  });

  test("--continue maps to the session the registry names, not an older transcript", () => {
    const rows = liveClaudes(inputs({ procs: [ps(7203, "claude --agent manager --continue")], registry: [reg(7203, 7, { sessionId: S(70) })], newestSession: () => S(1) }));
    expect(rows[0]!.sessionId).toBe(S(70));
  });

  test("without a registry file: cwd from the process, session from the newest transcript since its start, unclaimed ones only", () => {
    const seen: [string, number, string[]][] = [];
    const rows = liveClaudes(inputs({
      procs: [ps(10, "claude --continue", 600), ps(11, "claude --agent manager")],
      registry: [reg(11, 11, { cwd: "/w/a" })],
      cwdOf: (pid) => (pid === 10 ? "/w/a" : null),
      newestSession: (cwd, since, taken) => (seen.push([cwd, since, [...taken]]), S(12)),
    }));
    expect(rows.map((r) => r.sessionId)).toEqual([S(12), S(11)]);
    expect(seen).toEqual([["/w/a", NOW - 600_000, [S(11)]]]);
  });

  test("a session guessed from the newest transcript is flagged; a registry or --resume one is not", () => {
    const guessed = liveClaudes(inputs({ procs: [ps(10, "claude")], cwdOf: () => "/w/a", newestSession: () => S(9) }));
    expect(guessed[0]).toMatchObject({ sessionId: S(9), guessed: true });
    const named = liveClaudes(inputs({ procs: [ps(10, `claude --resume ${S(5)}`), ps(11, "claude")], registry: [reg(11, 11, { sessionId: S(6), cwd: "/w/a" })], cwdOf: () => "/w/a" }));
    expect(named.map((r) => r.guessed)).toEqual([undefined, undefined]);
  });

  test("--resume <id> names the session when the registry has none", () => {
    const rows = liveClaudes(inputs({ procs: [ps(10, `claude --resume ${S(5)}`)], cwdOf: () => "/w/a", newestSession: () => S(9) }));
    expect(rows[0]!.sessionId).toBe(S(5));
  });

  test("an unregistered process with no transcript yet, or no readable cwd, is left out", () => {
    expect(liveClaudes(inputs({ procs: [ps(10, "claude")], cwdOf: () => "/w/a" }))).toEqual([]);
    expect(liveClaudes(inputs({ procs: [ps(10, "claude")], newestSession: () => S(1) }))).toEqual([]);
  });

  test("a registry file left by an earlier process with the same pid is ignored", () => {
    const rows = liveClaudes(inputs({ procs: [ps(10, "claude", 60)], registry: [reg(10, 1, { startedAt: NOW - 86_400_000 })], cwdOf: () => "/w/new", newestSession: () => S(2) }));
    expect(rows.map((r) => [r.sessionId, r.cwd])).toEqual([[S(2), "/w/new"]]);
  });

  test("the agent: --agent wins, then the registry, then the project/user settings", () => {
    const rows = liveClaudes(inputs({
      procs: [ps(1, "claude --agent=ops-manager"), ps(2, "claude"), ps(3, "claude")],
      registry: [reg(1, 1, { agent: "manager" }), reg(2, 2, { agent: "manager" }), reg(3, 3, { agent: undefined })],
      settingsAgent: (cwd) => (cwd === "/w/p3" ? "web-manager" : null),
    }));
    expect(rows.map((r) => r.agent)).toEqual(["ops-manager", "manager", "web-manager"]);
  });
});

describe("liveStatus: Working only on real activity", () => {
  test("activity within the window is Working; older is Idle, whatever the registry says", () => {
    expect(liveStatus("idle", NOW - WORKING_WINDOW_MS + 1000, NOW)).toBe("busy");
    expect(liveStatus("idle", NOW - WORKING_WINDOW_MS, NOW)).toBe("idle");
    expect(liveStatus("shell", NOW - 86_400_000, NOW)).toBe("idle");
  });
  test("a registry turn in progress is Working until it goes stale; a waiting prompt is Waiting", () => {
    expect(liveStatus("busy", NOW - 10 * 60_000, NOW)).toBe("busy");
    expect(liveStatus("busy", NOW - OPEN_TURN_MAX_MS, NOW)).toBe("idle");
    expect(liveStatus("waiting", NOW - 86_400_000, NOW)).toBe("waiting");
  });
  test("last activity is the newest of transcript, registry status change and start", () => {
    const rows = liveClaudes(inputs({ procs: [ps(1, "claude", 2 * 86_400)], registry: [reg(1, 1, { status: "shell", statusUpdatedAt: NOW - 86_400_000, startedAt: NOW - 2 * 86_400_000 })], lastActivity: () => NOW - 30_000 }));
    expect(rows[0]).toMatchObject({ status: "busy", lastActivity: new Date(NOW - 30_000).toISOString() });
    const stale = liveClaudes(inputs({ procs: [ps(1, "claude", 2 * 86_400)], registry: [reg(1, 1, { status: "shell", statusUpdatedAt: NOW - 86_400_000, startedAt: NOW - 2 * 86_400_000 })] }));
    expect(stale[0]).toMatchObject({ status: "idle", lastActivity: new Date(NOW - 86_400_000).toISOString() });
  });
});

describe("outsideSessions with the scan", () => {
  test("a process-only manager carries its agent, pid and activity time, not its start time", () => {
    const [r] = outsideSessions([], [{ sessionId: S(1), pid: 7, cwd: "/w", status: "idle", agent: "manager", startedAt: NOW - 86_400_000, lastActivity: new Date(NOW - 60_000).toISOString() }], [], NOW);
    expect(r).toMatchObject({ kind: "manager", mainAgent: "manager", pid: 7, alive: true, lastTs: new Date(NOW - 60_000).toISOString() });
  });
  test("a db-live session whose process is gone is not alive (never listed as a running manager)", () => {
    const live = [{ id: S(2), title: "t", project_cwd: "/w", main_agent: "manager", last_ts: new Date(NOW - 60_000).toISOString() }] as never;
    const [r] = outsideSessions(live, [], [], NOW);
    expect(r).toMatchObject({ alive: false, kind: "manager" });
  });
});

describe("scan I/O helpers (temp HOME)", () => {
  test("readRegistry skips broken files and non-pid names", () => {
    const dir = join(home.claude, "sessions");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "10.json"), JSON.stringify({ pid: 10, sessionId: S(1) }));
    writeFileSync(join(dir, "11.json"), "{broken");
    writeFileSync(join(dir, "10.abc.key"), "x");
    expect(readRegistry()).toEqual([{ pid: 10, sessionId: S(1) }]);
  });

  test("lastActivityOf reads the last user/assistant line, skipping system and summary lines", () => {
    const f = join(home.home, "t.jsonl");
    writeFileSync(f, [
      JSON.stringify({ type: "user", timestamp: "2026-12-01T10:00:00Z" }),
      JSON.stringify({ type: "assistant", timestamp: "2026-12-01T10:05:00Z" }),
      JSON.stringify({ type: "system", subtype: "away_summary", timestamp: "2026-12-02T10:00:00Z" }),
      JSON.stringify({ type: "data-flow-records" }),
    ].join("\n") + "\n");
    expect(lastActivityOf(f)).toBe(Date.parse("2026-12-01T10:05:00Z"));
    expect(lastActivityOf(join(home.home, "none.jsonl"))).toBeNull();
  });

  test("newestSession and settingsAgent read the cwd's project dir and settings", () => {
    const cwd = join(home.home, "proj");
    mkdirSync(join(cwd, ".claude"), { recursive: true });
    mkdirSync(projectDirOf(cwd), { recursive: true });
    writeFileSync(join(projectDirOf(cwd), `${S(1)}.jsonl`), "{}\n");
    expect(newestSession(cwd, 0, new Set())).toBe(S(1));
    expect(newestSession(cwd, 0, new Set([S(1)]))).toBeNull();
    expect(newestSession(cwd, Date.now() + 60_000, new Set())).toBeNull();
    expect(settingsAgent(cwd)).toBeNull();
    mkdirSync(home.claude, { recursive: true });
    writeFileSync(join(home.claude, "settings.json"), JSON.stringify({ agent: "manager" }));
    expect(settingsAgent(cwd)).toBe("manager");
    writeFileSync(join(cwd, ".claude", "settings.local.json"), JSON.stringify({ agent: "web-manager" }));
    expect(settingsAgent(cwd)).toBe("web-manager");
  });

  test("scanLiveClaudes joins a fake process table with the registry on disk", async () => {
    const dir = join(home.claude, "sessions");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "42.json"), JSON.stringify({ pid: 42, sessionId: S(4), cwd: "/w/x", startedAt: NOW - 60_000, agent: "manager", status: "idle", statusUpdatedAt: NOW - 60_000 }));
    const rows = await scanLiveClaudes(NOW, [ps(42, "claude --continue", 60)]);
    expect(rows).toEqual([{ pid: 42, sessionId: S(4), cwd: "/w/x", agent: "manager", startedAt: NOW - 60_000, lastActivity: new Date(NOW - 60_000).toISOString(), status: "busy" }]);
  });
});

test("sessionArgs keeps a positional prompt but drops subcommands and print mode", () => {
  expect(sessionArgs("claude fix the bug")).toEqual(["fix", "the", "bug"]);
  expect(sessionArgs("claude agents --json")).toBeNull();
  expect(sessionArgs("claude --print hi")).toBeNull();
});

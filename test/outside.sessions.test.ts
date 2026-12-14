import { describe, expect, test } from "bun:test";
import { outsideSessions, QUIET_RESUME_MS, type AgentEntry } from "../src/managers/outside.sessions.ts";
import type { LiveSession } from "../src/server/dashboard.types.ts";

const NOW = Date.parse("2026-11-28T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const live = (id: string, lastMs: number): LiveSession => ({
  id, title: `t-${id}`, project_cwd: "/p", model: "m", last_ts: ago(lastMs), context_used: 0, context_window: 1, context_left_pct: 100, cost_usd: 0,
});
const agent = (sessionId: string, status: string, extra: Partial<AgentEntry> = {}): AgentEntry => ({ id: sessionId.slice(0, 8), sessionId, cwd: "/p", kind: "background", status, ...extra });
const run = (l: LiveSession[], a: AgentEntry[] | null, owned: string[] = []) => outsideSessions(l, a, owned, NOW);
const byId = (rows: ReturnType<typeof run>, id: string) => rows.find((r) => r.sessionId === id)!;

describe("outsideSessions continue options", () => {
  test("claude agents available: not alive offers resume then fork", () => {
    const rows = run([live("s1", 1000)], []);
    expect(byId(rows, "s1").continueOptions).toEqual(["resume", "fork"]);
    expect(byId(rows, "s1").alive).toBe(false);
  });

  test("alive busy, waiting and idle sessions get fork only, never a plain resume", () => {
    const rows = run(
      [live("b", 1000), live("w", 1000), live("i", 1000)],
      [agent("b", "busy"), agent("w", "waiting"), agent("i", "idle")],
    );
    for (const id of ["b", "w", "i"]) {
      expect(byId(rows, id).continueOptions).toEqual(["fork"]);
      expect(byId(rows, id).alive).toBe(true);
      expect(byId(rows, id).source).toBe("both");
    }
    expect(byId(rows, "b").status).toBe("busy");
    expect(byId(rows, "w").status).toBe("waiting");
    expect(byId(rows, "i").status).toBe("idle");
  });

  test("real 2.1.332 shape: idle status with blocked state counts as waiting", () => {
    const rows = run([], [agent("x", "idle", { state: "blocked" })]);
    expect(byId(rows, "x").status).toBe("waiting");
    expect(byId(rows, "x").source).toBe("agents");
    expect(byId(rows, "x").continueOptions).toEqual(["fork"]);
  });

  test("claude agents unavailable: fork only until quiet for 10 minutes", () => {
    const rows = run([live("fresh", QUIET_RESUME_MS - 1), live("quiet", QUIET_RESUME_MS)], null);
    expect(byId(rows, "fresh").continueOptions).toEqual(["fork"]);
    expect(byId(rows, "quiet").continueOptions).toEqual(["resume", "fork"]);
  });

  test("claude agents unavailable and an unreadable timestamp: fork only", () => {
    const bad = { ...live("odd", 0), last_ts: "not a date" };
    expect(run([bad], null)[0]!.continueOptions).toEqual(["fork"]);
  });

  test("recorded: set for sessions the db has, absent for a running one not indexed yet (its null agent is unknown, not plain)", () => {
    const known = { k: { title: null, project_cwd: "/p", main_agent: null, last_ts: null } };
    const rows = outsideSessions([live("s1", 1000)], [agent("k", "idle"), agent("u", "idle")], [], NOW, [], {}, known);
    expect([byId(rows, "s1").recorded, byId(rows, "k").recorded, byId(rows, "u").recorded]).toEqual([true, true, undefined]);
  });

  test("host-owned ids are excluded from both sources", () => {
    const rows = run([live("mine", 1000), live("other", 1000)], [agent("mine", "idle"), agent("zzz", "busy")], ["mine"]);
    expect(rows.map((r) => r.sessionId).sort()).toEqual(["other", "zzz"]);
  });

  test("agent entries without a sessionId are ignored", () => {
    expect(run([], [{ id: "abc", status: "busy" }])).toEqual([]);
  });
});

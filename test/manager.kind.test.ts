import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { liveSessions } from "../src/db/dashboard.repository.ts";
import { isManagerAgent } from "../src/managers/manager.kind.ts";
import { outsideSessions } from "../src/managers/outside.sessions.ts";
import { STALE_AFTER_MS, STALL_AFTER_MS, writeBeat } from "../src/policy/heartbeat.ts";
import { outsideNow, resetAgentsCache, runningWorkers } from "../src/server/managers.service.ts";
import type { LiveSession } from "../src/server/dashboard.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = Date.parse("2026-11-30T12:00:00Z"); // test-only
const SESSION = "11111111-1111-4111-8111-111111111111"; // test-only

describe("isManagerAgent", () => {
  test("the manager preset or the configured main agent, nothing else", () => {
    expect(isManagerAgent("manager")).toBe(true);
    expect(isManagerAgent("boss", "boss")).toBe(true);
    expect(isManagerAgent("boss")).toBe(false);
    expect(isManagerAgent("coder", "boss")).toBe(false);
    expect(isManagerAgent(null, "boss")).toBe(false);
    expect(isManagerAgent(null)).toBe(false);
    expect(isManagerAgent("")).toBe(false);
  });
});

const live = (id: string, main_agent: string | null, minAgo: number): LiveSession & { main_agent: string | null } => ({
  id, title: id, project_cwd: "/p", model: "m", last_ts: new Date(NOW - minAgo * 60_000).toISOString(), context_used: 0, context_window: 1, context_left_pct: 100, cost_usd: 0, main_agent,
});

describe("outsideSessions kind", () => {
  test("sets kind and mainAgent, and sorts newest first", () => {
    const rows = outsideSessions([live("old-mgr", "manager", 30), live("plain", null, 1), live("boss", "boss", 5), live("coder", "coder", 10)], [], [], NOW, ["boss"]);
    expect(rows.map((r) => r.sessionId)).toEqual(["plain", "boss", "coder", "old-mgr"]);
    expect(rows.map((r) => [r.kind, r.mainAgent])).toEqual([["session", null], ["manager", "boss"], ["session", "coder"], ["manager", "manager"]]);
    expect(rows.every((r) => r.workers === 0)).toBe(true);
  });

  test("a session known only to `claude agents` is a plain session", () => {
    const [row] = outsideSessions([], [{ sessionId: "a1", status: "busy" }], [], NOW);
    expect(row).toMatchObject({ kind: "session", mainAgent: null, workers: 0 });
  });
});

describe("liveSessions main_agent", () => {
  let db: Database;
  beforeEach(() => { db = openDb(); });
  afterEach(() => { resetAgentsCache(); db.close(); });

  test("selects the session's main_agent", () => {
    db.run("INSERT INTO sessions (id, project_cwd, main_agent, first_ts, last_ts) VALUES (?, '/p', 'manager', ?, ?)", [SESSION, new Date(NOW).toISOString(), new Date(NOW).toISOString()]);
    db.run("INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain) VALUES ('m1', ?, ?, 'claude-opus-4-1', 10, 0, 0, 0, 5, 0, 0, 0.01, 'test', 0)", [SESSION, new Date(NOW).toISOString()]);
    expect(liveSessions(db, new Date(NOW - 60_000).toISOString(), 10).map((r) => [r.id, r.main_agent])).toEqual([[SESSION, "manager"]]);
  });

  test("outsideNow counts running workers only: ended and done ones are excluded", async () => {
    const beat = (agent: string, ageMs: number, ev: "tool" | "stop" = "tool") => writeBeat(SESSION, agent, { v: 1, ts: NOW - ageMs, ev, type: "wkr", tool: "Edit" });
    beat("a1", 1_000); // working
    beat("a2", STALL_AFTER_MS + 60_000); // stalled
    beat("a3", 1_000, "stop"); // done
    beat("a4", STALE_AFTER_MS + 60_000); // ended
    expect(runningWorkers(SESSION, NOW)).toBe(2);
    resetAgentsCache(async () => [{ sessionId: SESSION, id: "x", status: "busy" }]);
    const row = (await outsideNow(db, NOW)).find((r) => r.sessionId === SESSION);
    expect(row).toMatchObject({ workers: 2, stalledWorkers: 1, kind: "session" });
  });
});

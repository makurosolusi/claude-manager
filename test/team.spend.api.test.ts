import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { privatePath, setPrivacy } from "../src/server/privacy.state.ts";
import { MAX_TEAM_GROUPS, OTHER_AGENT, TEAM_TOP_AGENTS, type TeamSpendResponse } from "../src/server/team.spend.api.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic rows, never real logs.
useTempHome();
const NOW = new Date().toISOString();
let db: Database;
let n = 0;
beforeEach(() => { db = openDb(); });
afterEach(() => { setPrivacy(false); db.close(); });

const call = async (q = "", method = "GET") => (await handleRequest(new Request(`http://127.0.0.1:5757/api/usage/teams${q}`, { method }), db, 5757))!;
const body = async (q = "") => (await (await call(q)).json()) as TeamSpendResponse;
const session = (id: string, main: string | null = null, cwd: string | null = null) =>
  db.run("INSERT INTO sessions (id, project_cwd, main_agent) VALUES (?, ?, ?)", [id, cwd, main]);
const agent = (id: string, s: string, type: string | null) => db.run("INSERT INTO agents (id, session_id, agent_type) VALUES (?, ?, ?)", [id, s, type]);
const req = (s: string, a: string | null, cost: number | null, ts = NOW) => db.run(
  `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
   VALUES (?, ?, ?, ?, 'claude-opus-5-5', 1, 0, 0, 0, 1, 0, 0, ?, 'v', 0)`, [`m${n++}`, s, a, ts, cost]);

async function withFrontend() {
  const config = await loadConfig();
  await saveConfig({ ...config, divisions: { list: [{ id: "frontend", name: "Frontend", purpose: "UI", manager: "planner", roster: ["coder"], color: "violet" }] } });
}

describe("GET /api/usage/teams", () => {
  test("empty database", async () => {
    expect(await body()).toEqual({ items: [], total_cost: 0, truncated: false });
  });

  test("sessions run by a division's manager belong to it; the rest is outside teams; most expensive team first", async () => {
    await withFrontend();
    session("d1", "manager"); session("f1", "frontend-manager"); session("p1"); session("old", "frontend-manager");
    agent("a1", "f1", "coder"); agent("a2", "f1", "reviewer"); agent("a3", "d1", "coder"); agent("a4", "f1", null);
    req("f1", null, 2); req("f1", "a1", 5); req("f1", "a1", 1); req("f1", "a2", 1); req("f1", "a4", 0.5); req("f1", null, null);
    req("d1", null, 1); req("d1", "a3", 0.25);
    req("p1", null, 3);
    req("old", "a1", 100, "2020-01-01T00:00:00.000Z");
    const { items, total_cost, truncated } = await body("?since=2026-01-01");
    expect(items.map((t) => [t.id, t.name, t.manager, t.cost_usd])).toEqual([["frontend", "Frontend", "planner", 9.5], [null, "Outside teams", null, 3], ["default", "Default", "manager", 1.25]]);
    // The manager's own turns are listed under its base role; an untyped helper counts in the total only.
    expect(items[0]!.agents).toEqual([{ name: "coder", cost_usd: 6, requests: 2 }, { name: "planner", cost_usd: 2, requests: 2, manager: true }, { name: "reviewer", cost_usd: 1, requests: 1 }]);
    expect([items[0]!.requests, items[0]!.unpriced, items[0]!.color]).toEqual([6, 1, "violet"]);
    expect(items[1]!.agents).toEqual([]); // plain sessions: no named agent
    expect([total_cost, truncated]).toEqual([13.75, false]);
  });

  test("lists the top agents per team and counts the rest", async () => {
    session("d1", "manager");
    for (let i = 0; i < TEAM_TOP_AGENTS + 2; i++) { agent(`a${i}`, "d1", `agent-${i}`); req("d1", `a${i}`, i + 1); }
    const [team] = (await body()).items;
    expect([team!.agents.length, team!.more, team!.agents[0]!.name]).toEqual([TEAM_TOP_AGENTS, 2, `agent-${TEAM_TOP_AGENTS + 1}`]);
  });

  test(`reads at most ${MAX_TEAM_GROUPS} groups and says so`, async () => {
    session("d1", "manager");
    for (let i = 0; i <= MAX_TEAM_GROUPS; i++) { agent(`a${i}`, "d1", `agent-${i}`); req("d1", `a${i}`, 1); }
    expect((await body()).truncated).toBe(true);
  });

  test("privacy mode names only claude-manager's own agents and never leaks a foreign main agent", async () => {
    session("d1", "manager"); session("p1", "my-plugin:boss");
    agent("a1", "d1", "coder"); agent("a2", "d1", "my-plugin:lint");
    req("d1", "a1", 1); req("d1", "a2", 2); req("p1", null, 1);
    setPrivacy(true);
    const { items } = await body();
    expect(items.find((t) => t.id === "default")!.agents.map((a) => a.name)).toEqual([OTHER_AGENT, "coder"]);
    expect(JSON.stringify(items)).not.toContain("my-plugin");
  });

  test("?project= narrows to exact projects, and in privacy mode takes the masked name the page shows", async () => {
    session("a", "manager", "/srv/secret/app"); session("b", "manager", "/srv/other/web");
    req("a", null, 2); req("b", null, 5);
    expect((await body(`?project=${encodeURIComponent("/srv/secret/app")}`)).total_cost).toBe(2);
    setPrivacy(true);
    const masked = privatePath("/srv/secret/app");
    expect(masked).toMatch(/^\[path [0-9a-f]{8}\]$/);
    const res = await body(`?project=${encodeURIComponent(masked)}`);
    expect(res.total_cost).toBe(2);
    expect(JSON.stringify(res)).not.toContain("/srv/");
    expect((await body(`?project=${encodeURIComponent("[path 00000000]")}`)).items).toEqual([]); // an unknown name matches nothing, never a guess
  });

  test("a bad since is 400 and writes are refused", async () => {
    expect((await call("?since=soon")).status).toBe(400);
    expect((await call("", "POST")).status).toBe(405);
  });
});

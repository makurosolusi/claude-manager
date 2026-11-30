import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAgents } from "../src/agents/agents.catalog.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import type { AgentUseResponse } from "../src/server/agents.types.ts";
import { MAX_AGENT_USE } from "../src/server/agent-use.api.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic rows and files, never real logs.
const ctx = useTempHome();
const NOW = new Date().toISOString();
let db: Database;
let n = 0;
beforeEach(() => { db = openDb(); });
afterEach(() => { setPrivacy(false); db.close(); });

const call = async (q = "", method = "GET") => (await handleRequest(new Request(`http://127.0.0.1:5757/api/agent-use${q}`, { method }), db, 5757))!;
const body = async (q = "") => (await (await call(q)).json()) as AgentUseResponse;
const session = (id: string, o: { title?: string; cwd?: string; main?: string } = {}) =>
  db.run("INSERT INTO sessions (id, title, project_cwd, main_agent) VALUES (?, ?, ?, ?)", [id, o.title ?? null, o.cwd ?? null, o.main ?? null]);
const agent = (id: string, s: string, type: string) => db.run("INSERT INTO agents (id, session_id, agent_type) VALUES (?, ?, ?)", [id, s, type]);
const req = (s: string, a: string | null = null, ts = NOW) => db.run(
  `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
   VALUES (?, ?, ?, ?, 'claude-opus-5-5', 1, 0, 0, 0, 1, 0, 0, 1, 'v', 0)`, [`m${n++}`, s, a, ts]);

describe("GET /api/agent-use", () => {
  test("empty database", async () => {
    expect(await body()).toEqual({ items: [], truncated: false });
  });

  test("one row per agent and session, counting runs, newest first; plain main and untyped subagents are left out", async () => {
    session("s1", { title: "Fix login", cwd: "/w/app", main: "manager" });
    session("s2");
    agent("a1", "s1", "coder"); agent("a2", "s1", "coder"); agent("a3", "s2", "reviewer");
    req("s1", "a1"); req("s1", "a1"); req("s1", "a2"); req("s2"); req("s2", "a3", "2026-11-01T00:00:00.000Z");
    db.run("INSERT INTO agents (id, session_id) VALUES ('a4', 's2')");
    req("s2", "a4"); req("s1");
    const { items } = await body("?since=2026-01-01");
    expect(items.map((i) => [i.agent, i.session_id, i.runs])).toEqual([["coder", "s1", 2], ["manager", "s1", 1], ["reviewer", "s2", 1]]);
    expect(items[0]).toEqual({ agent: "coder", session_id: "s1", title: "Fix login", project_cwd: "/w/app", main_agent: "manager", runs: 2, last_ts: NOW });
    expect((await body("?since=2099-01-01")).items).toEqual([]);
  });

  test("caps at 200 rows and says so", async () => {
    for (let i = 0; i <= MAX_AGENT_USE; i++) { session(`s${i}`); agent(`a${i}`, `s${i}`, "coder"); req(`s${i}`, `a${i}`); }
    const over = await body();
    expect([over.items.length, over.truncated]).toEqual([200, true]);
    db.run("DELETE FROM requests WHERE session_id = 's0'");
    const exact = await body();
    expect([exact.items.length, exact.truncated]).toEqual([200, false]);
  });

  test("privacy mode drops the owner's own agents before the cap and masks titles and paths", async () => {
    session("s1", { title: "see /srv/secret/app now", cwd: "/srv/secret/app", main: "my-plugin:boss" });
    agent("a1", "s1", "coder"); agent("a2", "s1", "my-plugin:lint");
    req("s1", "a1"); req("s1", "a2"); req("s1");
    expect((await body()).items).toHaveLength(3);
    setPrivacy(true);
    const { items } = await body();
    expect(items.map((i) => i.agent)).toEqual(["coder"]);
    expect(items[0]).toMatchObject({ project_cwd: expect.stringMatching(/^\[path [0-9a-f]{8}\]$/), main_agent: null });
    expect(JSON.stringify(items)).not.toContain("secret");
  });

  test("a bad since is 400 and writes are refused", async () => {
    expect((await call("?since=soon")).status).toBe(400);
    expect((await call("", "POST")).status).toBe(405);
  });
});

describe("where external agents come from", () => {
  const put = (path: string, text: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };
  test("plugin, project and own files name their owner; denied agents are marked", async () => {
    const root = join(ctx.claude, "plugins", "cache", "acme");
    put(join(ctx.claude, "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "acme@market": [{ scope: "user", installPath: root }], "off@market": [{ scope: "user", installPath: join(root, "..", "off") }] } }));
    put(join(ctx.claude, "settings.json"), JSON.stringify({ enabledPlugins: { "acme@market": true, "off@market": false }, permissions: { deny: ["Agent(Explore)"] } }));
    put(join(root, "agents", "lint.md"), "---\nname: lint\ndescription: Lints\nmodel: haiku\n---\nbody");
    put(join(root, "..", "off", "agents", "gone.md"), "---\nname: gone\n---\n");
    put(join(ctx.claude, "agents", "mine.md"), "---\nname: mine\n---\n");
    const repo = join(ctx.home, "shop");
    put(join(repo, ".claude", "agents", "cart.md"), "---\nname: cart\n---\n");
    const { items } = await buildAgents(await loadConfig(), [], { cwd: repo });
    const get = (name: string) => items.find((r) => r.name === name);
    expect(get("acme:lint")).toMatchObject({ source: "plugin", description: "Lints", alias: "haiku", origin: { plugin: "acme", path: join(root, "agents", "lint.md") } });
    expect(get("off:gone")).toBeUndefined();
    expect(get("mine")!.origin).toEqual({ path: join(ctx.claude, "agents", "mine.md") });
    expect(get("cart")!.origin).toEqual({ project: "shop", path: join(repo, ".claude", "agents", "cart.md") });
    expect(get("Explore")!.denied).toBe(true);
    expect(get("Plan")!.denied).toBeUndefined();
  });
});

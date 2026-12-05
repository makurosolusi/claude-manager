import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultMeta, readBrain, writeBrain, writeMeta } from "../src/brain/brain.store.ts";
import { OPS } from "../src/control/ops.catalog.ts";
import { openDb } from "../src/db/db.schema.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { resetAgentsCache } from "../src/server/managers.service.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { useTempHome } from "./test.home.ts";

// Every GET of the operations catalog is asked in privacy mode, so a new route that sends a path fails here.
// test-only: a demo HOME and synthetic rows.
const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const ID = "4b0cf840-1111-4222-8333-444455556666";
const KEY = "-demo-code-app";
const OUT = "/srv/demo/outside";
const OUT2 = "/srv/demo/other";
let db: Database;
let host: { stop(): void };
let app = "";
const PATH0 = process.env.PATH;

const record = (): ManagerRecord => ({
  id: ID, cwd: app, projectKey: KEY, brainKey: KEY, agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: join(ctx.claude, "projects", "x", `${ID}.jsonl`),
  createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [],
});

beforeEach(() => {
  // realpath: the app resolves git roots, and macOS's tmpdir is a symlink.
  ctx.home = realpathSync(ctx.home);
  Object.assign(process.env, { HOME: ctx.home, CLAUDE_CONFIG_DIR: join(ctx.home, ".claude"), CLAUDE_MANAGER_HOME: join(ctx.home, ".claude-manager") });
  ctx.claude = join(ctx.home, ".claude");
  // GET /api/claude/plugins runs `claude plugin list` when a claude is on PATH: a stand-in keeps the route off the real CLI (slow under load).
  const bin = join(ctx.home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "claude"), '#!/bin/sh\necho \'{"installed":[],"available":[]}\'\n');
  chmodSync(join(bin, "claude"), 0o755);
  process.env.PATH = `${bin}:${PATH0}`;
  app = join(ctx.home, "code", "app");
  for (const d of [app, join(app, ".claude"), join(ctx.claude, "skills", "demo"), join(ctx.claude, "projects", "x")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(ctx.claude, "settings.json"), JSON.stringify({ statusLine: { type: "command", command: `${ctx.home}/bin/line` }, hooks: { Stop: [{ hooks: [{ type: "command", command: `${ctx.home}/bin/hook` }] }] }, permissions: { additionalDirectories: [`${ctx.home}/code`] } }));
  writeFileSync(join(ctx.claude, "CLAUDE.md"), "# Notes\n");
  writeFileSync(join(app, "CLAUDE.md"), "# App\n");
  writeFileSync(join(app, ".mcp.json"), JSON.stringify({ mcpServers: { demo: { command: `${ctx.home}/bin/mcp` } } }));
  writeFileSync(join(ctx.claude, "skills", "demo", "SKILL.md"), "---\nname: demo\ndescription: d\n---\nbody\n");
  writeFileSync(join(ctx.claude, "projects", "x", `${ID}.jsonl`), `${JSON.stringify({ type: "user", sessionId: ID, uuid: "u1", timestamp: "2026-11-28T10:00:00Z", cwd: app, message: { role: "user", content: "hi" } })}\n`);
  mkdirSync(join(ctx.home, ".claude-manager"), { recursive: true });
  writeFileSync(join(ctx.home, ".claude-manager", "config.json"), JSON.stringify({ hiddenProjects: [join(ctx.home, "old"), OUT2] }));
  db = openDb();
  const now = new Date().toISOString();
  for (const [id, cwd] of [["s1", app], ["s2", OUT], ["s3", OUT2], [ID, app]] as const) {
    db.run("INSERT INTO sessions (id, project_cwd, title, last_ts, first_ts) VALUES (?, ?, ?, ?, ?)", [id, cwd, `work in ${cwd}`, now, now]);
    db.run("INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain) VALUES (?, ?, '', ?, 'claude-opus-5', 1, 0, 0, 0, 1, 0, 0, 0.5, 'x', 0)", [`m-${id}`, id, now]);
  }
  writeBrain(KEY, { seq: 0, sections: readBrain(KEY).sections }, readBrain(KEY).etag);
  writeMeta(KEY, { ...defaultMeta(), cwd: app });
  const status = () => ({ manager: record(), events: [], openCalls: [], approvals: [], crashMax: 3 }) as never;
  host = serveHost({ handlers: {
    ping: () => ({ pid: process.pid, startedAt: "", uptimeMs: 1, managers: 1, version: "test" }), list: () => ({ managers: [record()] }), status,
    workers: () => ({ workers: [] }), approvals: () => ({ items: [{ id: "a1", managerId: ID, tool: "Bash", input: { command: `cat ${app}/x` } }] }),
  } as unknown as HostHandlers });
  setPrivacy(true);
  resetAgentsCache();
});
afterEach(() => { process.env.PATH = PATH0; setPrivacy(false); host.stop(); db.close(); });

const get = async (path: string) => (await handleRequest(new Request(BASE + path), db, PORT))!;

const PARAM: Record<string, string> = { key: KEY, name: "coder", preset: "auto" };
const QUERY: Record<string, string> = { ids: ID, scope: "user" };
// service.show asks the OS supervisor of this machine, so it runs below with fake deps.
for (const op of OPS.filter((o) => o.method === "GET" && o.id !== "service.show")) {
  test(`${op.id}: no absolute path`, async () => {
    const path = op.path.replace(/:(\w+)/g, (_, k: string) => PARAM[k] ?? (op.path.startsWith("/api/sessions") ? "s1" : ID));
    const url = new URL(BASE + path);
    for (const f of op.fields ?? []) if (f.required && QUERY[f.name]) url.searchParams.set(f.name, QUERY[f.name]!);
    if (path === "/api/sessions") url.searchParams.set("facets", "1");
    if (path === "/api/sessions/groups") url.searchParams.set("by", "project");
    if (path === "/api/claude/file") url.searchParams.set("id", ((await (await get("/api/claude/memory")).json()) as { files?: { id: string }[] }).files?.[0]?.id ?? "x");
    if (path === "/api/policy/sleep/report") url.searchParams.set("since", "2026-11-28T22:00:00.000Z");
    const body = await (await get(url.pathname + url.search)).text();
    expect(body.match(new RegExp(`.{0,40}(${ctx.home}|/private${ctx.home}|/srv/demo).{0,20}`))?.[0] ?? null).toBeNull();
  });
}

test("ids sent in privacy mode come back: project filters, hidden list and the project param resolve them", async () => {
  const items = ((await (await get("/api/projects")).json()) as { items: { project: string }[] }).items.map((p) => p.project);
  expect(items).toContain(join("~", "code", "app")); // displayPath keeps the host separator
  expect(new Set(items).size).toBe(items.length);
  for (const p of items) {
    const r = (await (await get(`/api/sessions?project=${encodeURIComponent(p)}&archived=include`)).json()) as { total: number; items: { project_cwd: string }[] };
    expect(r.total).toBeGreaterThan(0);
    expect(r.items.every((s) => s.project_cwd === p)).toBe(true);
  }
  expect((await get(`/api/claude/settings?project=${encodeURIComponent(join("~", "code", "app"))}`)).status).toBe(200);
});

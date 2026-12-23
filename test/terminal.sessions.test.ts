import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../src/app.paths.ts";
import { openDb } from "../src/db/db.schema.ts";
import { writeOwned } from "../src/host/host.owned.ts";
import type { AgentEntry, OutsideSession } from "../src/managers/outside.sessions.ts";
import { writeBeat } from "../src/policy/heartbeat.ts";
import { markActor } from "../src/server/access.guard.ts";
import { outsideNow, resetAgentsCache } from "../src/server/managers.service.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { terminalModule } from "../src/server/terminal.api.ts";
import { makeWorkersModule } from "../src/server/workers.api.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { buildSidebar, NO_FILTERS, terminalLine, terminalSessionOf } from "../src/web/lib/workspace.sidebar.model.ts";
import { RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Claude Code sessions the owner runs in his own terminal: detected from the process scan + heartbeats (keyed by the
// hook's session_id), shown in the Workspace sidebar, and readable (owner only) through /api/managers/:id/terminal.

useTempHome();
const SID = "bbbbbbbb-0000-4000-8000-000000000001"; // test-only
const HOST = "bbbbbbbb-0000-4000-8000-000000000002"; // test-only
const CWD = "/repo/app"; // test-only
const NOW = Date.now();
const lines = (...l: unknown[]) => l.map((x) => JSON.stringify(x)).join("\n") + "\n";
const entry = (sessionId: string, status: string): AgentEntry => ({ sessionId, pid: 4242, cwd: CWD, status, lastActivity: new Date(NOW).toISOString() });

let db: Database;
beforeEach(() => { db = openDb(); });
afterEach(() => { resetAgentsCache(); db.close(); });

const scan = async (list: AgentEntry[]) => {
  resetAgentsCache(async () => list);
  return outsideNow(db, NOW);
};

describe("detection of a terminal session", () => {
  test("working: a running process plus its workers' heartbeats (keyed by session_id) give the count and the bots", async () => {
    writeBeat(SID, "a1", { v: 1, ts: NOW - 1000, ev: "tool", type: "coder", tool: "Edit" });
    writeBeat(SID, "a2", { v: 1, ts: NOW - 2000, ev: "stop", type: "tester" });
    const [row] = await scan([entry(SID, "idle")]);
    expect(row).toMatchObject({ sessionId: SID, alive: true, workers: 1, bots: ["coder"] });
    expect(terminalLine(row!)).toMatchObject({ state: { state: "working", reason: "workers" }, terminal: true, bots: ["coder"], id: `term:${SID}` });
  });

  test("needs you: Claude Code's registry says it waits (permission prompt)", async () => {
    const [row] = await scan([entry(SID, "waiting")]);
    expect(row!.status).toBe("waiting");
    expect(terminalLine(row!).state.state).toBe("waiting");
  });

  test("ended: the process is gone and the session left the live window, so the row disappears; quiet ones read idle", async () => {
    expect(await scan([])).toEqual([]);
    const quiet = { sessionId: SID, title: null, cwd: CWD, status: "unknown", workers: 0, lastTs: "2026-12-06T10:00:00Z" } as OutsideSession;
    expect(terminalLine(quiet)).toMatchObject({ state: { state: "idle" }, at: "2026-12-06T10:00:00Z", title: "Terminal session" });
  });

  test("a session the host owns is never listed as a terminal session", async () => {
    writeOwned({ [HOST]: process.pid });
    const rows = await scan([entry(HOST, "busy"), entry(SID, "busy")]);
    expect(rows.map((r) => r.sessionId)).toEqual([SID]);
  });
});

describe("sidebar aggregate", () => {
  const root = { id: CWD, name: "app", path_display: CWD };
  const term = (sessionId: string, status: OutsideSession["status"], workers = 0) =>
    ({ sessionId, title: "Fix the build", cwd: `${CWD}/src`, status, workers, bots: workers ? ["coder"] : [], lastTs: new Date(NOW).toISOString() }) as OutsideSession;
  const build = (terminal: OutsideSession[], managers: ManagerRow[] = []) =>
    buildSidebar({ roots: [root], doc: emptySidebar(), managers, titleOf: () => "chat", terminal, sort: "manual", filters: NO_FILTERS, query: "", now: NOW });

  test("a working terminal session marks its project working; one waiting marks it needs-you and rings the bell", () => {
    const working = build([term(SID, "idle", 1)]);
    const p = working.flat[0]!;
    expect(p.markers.working).toBe(true);
    expect(p.chats[0]).toMatchObject({ title: "Fix the build", terminal: true, state: { state: "working" } });
    const needs = build([term(SID, "waiting")]);
    expect(needs.groups[0]!.markers.needs).toBe(true);
    expect(needs.attention).toEqual([expect.objectContaining({ chat: `term:${SID}`, root: CWD, kind: "needs" })]);
    expect(terminalSessionOf(needs.attention[0]!.chat)).toBe(SID);
  });

  test("a session a Workspace chat holds is listed once, as that chat", () => {
    const m = { id: HOST, sessionId: SID, cwd: CWD, status: "working", createdAt: new Date(NOW).toISOString() } as ManagerRow;
    expect(build([term(SID, "busy")], [m]).flat[0]!.chats.map((c) => c.id)).toEqual([HOST]);
  });
});

describe("GET /api/managers/:id/terminal", () => {
  const dir = () => join(claudeDir(), "projects", "-repo-app");
  const fixture = () => {
    mkdirSync(join(dir(), SID, "subagents"), { recursive: true });
    writeFileSync(join(dir(), `${SID}.jsonl`), lines(
      { type: "user", uuid: "u1", message: { role: "user", content: "Fix the build" }, timestamp: "2026-12-06T09:00:00Z" },
      { type: "assistant", uuid: "a1", message: { role: "assistant", content: [{ type: "text", text: "On it." }] }, timestamp: "2026-12-06T09:00:05Z" },
    ));
    writeFileSync(join(dir(), SID, "subagents", "agent-w1.jsonl"), lines(
      { type: "user", isSidechain: true, message: { role: "user", content: "Run the tests." } },
      { type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "All green." }] } },
    ));
    writeBeat(SID, "w1", { v: 1, ts: NOW, ev: "tool", type: "tester", tool: "Bash" });
  };
  const req = (path: string, agent = false) => {
    const r = new Request(`http://127.0.0.1${path}`, { headers: { "x-cm-token": TOKEN } });
    if (agent) markActor(r, "manager:x");
    return r;
  };
  const get = (path: string, agent = false) => {
    const r = req(path, agent);
    return terminalModule.read(undefined as never, new URL(r.url), r, RW) as Promise<Response> | Response;
  };

  test("the transcript page and the workers its hooks saw; one worker's log from subagents/", async () => {
    fixture();
    const body = (await (await get(`/api/managers/${SID}/terminal`)).json()) as { page: { items: { text: string }[] }; workers: { taskId: string; type: string; status: string; transcriptPath: null }[] };
    expect(body.page.items.map((m) => m.text)).toEqual(["Fix the build", "On it."]);
    expect(body.workers).toEqual([expect.objectContaining({ taskId: "w1", type: "tester", status: "running", transcriptPath: null })]);
    const log = (await (await get(`/api/managers/${SID}/terminal/workers/w1/log`)).json()) as { log: { prompt: string; final: string } };
    expect(log.log).toMatchObject({ prompt: "Run the tests.", final: "All green." });
    expect(await (await get(`/api/managers/${SID}/terminal/workers/nope/log`)).json()).toEqual({ log: null });
  });

  test("each worker is linked to the Agent call that started it (result agentId, launch receipt, or brief), with its task", async () => {
    mkdirSync(join(dir(), SID, "subagents"), { recursive: true });
    const call = (id: string, n: number) => ({ type: "tool_use", id, name: "Agent", input: { subagent_type: "coder", description: `Task ${n}`, name: `wkr-coder-0${n}`, prompt: `Brief ${n}` } });
    writeFileSync(join(dir(), `${SID}.jsonl`), lines(
      { type: "user", uuid: "u1", message: { role: "user", content: "Go" } },
      { type: "assistant", uuid: "a1", message: { role: "assistant", content: [call("t1", 1), call("t2", 2), call("t3", 3)] } },
      { type: "user", uuid: "r1", toolUseResult: { agentId: "w1" }, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "done" }] } },
      { type: "user", uuid: "r2", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "Async agent launched successfully.\nagentId: w2" }] }] } },
    ));
    writeFileSync(join(dir(), SID, "subagents", "agent-w3.jsonl"), lines({ type: "user", isSidechain: true, message: { role: "user", content: "Brief 3" } }));
    for (const id of ["w1", "w2", "w3", "w4"]) writeBeat(SID, id, { v: 1, ts: NOW, ev: "tool", type: "coder" });
    const { workers } = (await (await get(`/api/managers/${SID}/terminal`)).json()) as { workers: { taskId: string; toolUseId?: string; description: string; name?: string }[] };
    const by = Object.fromEntries(workers.map((w) => [w.taskId, w]));
    expect(by.w1).toMatchObject({ toolUseId: "t1", description: "Task 1", name: "wkr-coder-01" });
    expect(by.w2).toMatchObject({ toolUseId: "t2", description: "Task 2" });
    expect(by.w3).toMatchObject({ toolUseId: "t3", description: "Task 3" });
    expect(by.w4!.toolUseId).toBeUndefined();
    expect(JSON.stringify(workers)).not.toContain("Brief"); // the brief only matches, it is never sent
  });

  test("an agent is refused; a host-owned session is readable (the owner may have resumed it in a terminal); a bad id is 400", async () => {
    fixture();
    const refused = await get(`/api/managers/${SID}/terminal`, true);
    expect(refused.status).toBe(403);
    expect((await get(`/api/managers/${SID}/terminal/workers/w1/log`, true)).status).toBe(403);
    writeOwned({ [SID]: process.pid });
    expect((await get(`/api/managers/${SID}/terminal`)).status).toBe(200);
    expect((await get("/api/managers/not-a-uuid/terminal")).status).toBe(400);
  });

  test("a GET without the page token (a paired device, or curl from an agent's shell) is refused on all three routes", async () => {
    fixture();
    for (const path of [`/api/managers/${SID}/terminal`, `/api/managers/${SID}/terminal/workers`, `/api/managers/${SID}/terminal/workers/w1/log`]) {
      const r = new Request(`http://127.0.0.1${path}`);
      expect((await terminalModule.read(undefined as never, new URL(r.url), r, RW) as Response).status).toBe(403);
    }
  });

  test("the host worker log route refuses an agent too, before asking the host", async () => {
    let asked = 0;
    const mod = makeWorkersModule(async () => { asked++; return { workers: [] }; });
    const r = req(`/api/managers/${SID}/workers/t1/log`, true);
    expect((await mod.read(undefined as never, new URL(r.url), r)!).status).toBe(403);
    expect(asked).toBe(0);
  });
});

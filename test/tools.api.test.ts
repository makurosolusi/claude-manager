import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeToolsModule, toolsModule, type ToolsHostCaller } from "../src/server/tools.api.ts";
import { seenPath } from "../src/tools/tools.seen.store.ts";
import type { ToolRow } from "../src/tools/tools.types.ts";
import { appendEvent, readHistory } from "../src/toolbox/store.history.ts";
import { loadVersion } from "../src/toolbox/store.read.ts";
import { recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import { toolProject } from "../src/toolbox/toolbox.host.checks.ts";
import { makeTool, projectDir } from "./toolbox.fixture.ts";
import { BASE, PORT, RO, RW, TOKEN, write, type WriteOver } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

const home = useTempHome();

function seeded() {
  mkdirSync(home.app, { recursive: true });
  const db = openDb(join(home.app, "data.db"));
  db.run("INSERT INTO tool_calls (tool_use_id, message_id, session_id, ts, name) VALUES ('t1', 'm', 's1', '2026-12-20T00:00:00.000Z', 'mcp__github__search')");
  db.run("INSERT INTO tool_calls (tool_use_id, message_id, session_id, ts, name) VALUES ('t2', 'm', 's1', '2026-12-20T00:00:00.000Z', 'OldTool')");
  return db;
}

const get = async (db: ReturnType<typeof seeded>, path: string) => {
  const res = await toolsModule.read(db, new URL(`${BASE}${path}`))!;
  return { status: res.status, body: (await res.json()) as any };
};

const list = async (db: ReturnType<typeof seeded>) => (await get(db, "/api/tools")).body as ToolRow[];

const put = async (db: ReturnType<typeof seeded>, o: { agent?: boolean; session?: typeof RW } = {}) => {
  const req = new Request(`${BASE}/api/tools/seen`, { method: "PUT", body: "{}", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" } });
  if (o.agent) markActor(req, "manager:abc");
  const res = await toolsModule.write(req, db, "/api/tools/seen", o.session ?? RW, PORT);
  return res.status;
};

describe("/api/tools", () => {
  test("lists described tools with what agents are told, and undescribed used ones too", async () => {
    const rows = await list(seeded());
    const named = (name: string) => rows.find((r) => r.name === name)!;
    expect(named("mcp__cm__usage")).toMatchObject({ origin: "cm", reach: ["reads"], isNew: false });
    expect(named("mcp__cm__usage").told!.length).toBeGreaterThan(0);
    expect(named("mcp__cm__terminal_run").inputs).toContain("command");
    expect(named("Read").roles.find((r) => r.name === "coder")!.access).toBe("yes");
    expect(named("mcp__github__search")).toMatchObject({ origin: "mcp", server: "github", group: "other", does: null, reach: null });
    expect(named("OldTool")).toMatchObject({ origin: "claude-code", does: null });
    expect(rows.some((r) => r.name === "mcp__cm__approve")).toBe(false);
    expect(new Set(rows.map((r) => r.name)).size).toBe(rows.length);
  });

  test("installed skills are listed", async () => {
    const dir = join(home.claude, "skills", "tidy-up");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "---\nname: tidy-up\ndescription: Tidies the notes\n---\nbody\n");
    expect((await list(seeded())).find((r) => r.name === "tidy-up")).toMatchObject({ origin: "skill", group: "skills", told: "Tidies the notes" });
  });

  test("new means added since the owner last looked; only the owner marks them seen", async () => {
    const db = seeded();
    expect(await put(db, { agent: true })).toBe(403);
    expect(await put(db, { session: RO })).toBe(403);
    expect(await Bun.file(seenPath()).exists()).toBe(false);
    expect(await put(db)).toBe(200);
    expectMode(seenPath(), 0o600);
    db.run("INSERT INTO tool_calls (tool_use_id, message_id, session_id, ts, name) VALUES ('t3', 'm', 's1', '2026-12-21T00:00:00.000Z', 'mcp__new__one')");
    expect((await list(db)).filter((r) => r.isNew).map((r) => r.name)).toEqual(["mcp__new__one"]);
  });

  test("use and recent answer for one tool; a missing name is refused", async () => {
    const db = seeded();
    expect((await get(db, "/api/tools/use")).body.tools).toHaveLength(2);
    expect((await get(db, "/api/tools/recent?name=OldTool")).body).toHaveLength(1);
    expect((await get(db, "/api/tools/recent")).status).toBe(400);
  });
});

describe("the verdict of GET /api/tools/toolbox", () => {
  test("is the one the store's rules count, so it never contradicts the state", async () => {
    const cwd = projectDir(home.home);
    makeTool("say-it", { cwd });
    const db = seeded();
    const author = readHistory("say-it").events[0]!.by;
    const other = { agentType: "reviewer", managerId: "m1", agentId: "judge", device: author.device };
    const add = (event: "tested" | "reviewed", by: typeof other | typeof author, ok: boolean, why: string) => {
      const { sha256, manifest } = loadVersion("say-it", 1);
      recordHistory("say-it", (announce) => appendEvent({ id: "say-it", version: 1, event, by, project: toolProject(cwd), why, sha256, reach: manifest.reach, ok }, announce));
    };
    const shown = async () => {
      const [v] = (await get(db, "/api/tools/toolbox?id=say-it")).body.versions;
      return [v.state, v.review && `${v.review.ok ? "passed" : "back"}: ${v.review.why}`];
    };

    add("reviewed", other, true, "before any test");
    expect(await shown()).toEqual(["draft", undefined]);
    add("tested", author, true, "ran");
    expect(await shown()).toEqual(["reviewed", "passed: before any test"]);
    add("tested", author, false, "ran again");
    expect(await shown()).toEqual(["draft", undefined]);
    add("tested", author, true, "ran");
    add("reviewed", author, false, "my own no");
    add("reviewed", author, true, "my own yes");
    add("reviewed", { agentType: "owner", managerId: "", device: author.device } as typeof other, true, "nobody known");
    expect(await shown()).toEqual(["reviewed", "passed: before any test"]);
    add("reviewed", other, false, "reads too much");
    add("reviewed", other, true, "changed my mind");
    expect(await shown()).toEqual(["tested", "back: reads too much"]);
  });
});

describe("POST /api/tools/toolbox/act", () => {
  const ACT = "/api/tools/toolbox/act";
  const KEY = "test-dashboard-key"; // test-only value
  const archive = { action: "archive", id: "say-it" };

  async function post(body: unknown, o: { answer?: () => unknown; over?: WriteOver; agent?: boolean; key?: string | null } = {}) {
    const calls: Parameters<ToolsHostCaller>[0][] = [];
    const mod = makeToolsModule(async (req) => {
      calls.push(req);
      return o.answer ? o.answer() : { ok: true };
    }, async () => (o.key === undefined ? KEY : o.key));
    const logs: unknown[][] = [];
    const spies = (["log", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation((...a: unknown[]) => void logs.push(a)));
    try {
      const req = new Request(`${BASE}${ACT}`, { method: "POST", body: JSON.stringify(body), headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" } });
      if (o.agent) markActor(req, "manager:abc");
      mkdirSync(home.app, { recursive: true });
      const db = openDb(join(home.app, "data.db"));
      const res = o.agent ? await mod.write(req, db, ACT, RW, PORT) : await write(mod, db, "POST", ACT, body, o.over);
      const text = await res.text();
      expect(text + JSON.stringify(logs.map((l) => l.map(String)))).not.toContain(KEY);
      return { status: res.status, body: JSON.parse(text), calls };
    } finally {
      for (const s of spies) s.mockRestore();
    }
  }

  test("is a write route", () => {
    expect(toolsModule.isWrite!("POST", ACT)).toBe(true);
  });

  test("archive and restore pass this boot's key and the owner's name to the host", async () => {
    for (const action of ["archive", "restore"] as const) {
      const r = await post({ action, id: "say-it" });
      expect(r).toMatchObject({ status: 200, body: { ok: true } });
      expect(r.calls).toEqual([{ verb: "tools.owner", args: { action, id: "say-it", by: "dashboard", key: KEY } }]);
    }
    const none = await post(archive, { key: null });
    expect(none.calls[0]!.args).not.toHaveProperty("key");
  });

  test("a yes or a no passes the version and content shown; taking it back needs neither", async () => {
    const shown = { id: "say-it", version: 2, sha256: "a".repeat(64) };
    for (const act of [{ action: "approve", ...shown }, { action: "refuse", ...shown }, { action: "unanswer", ...shown }, { action: "withdraw", id: "say-it" }] as const) {
      const r = await post(act);
      expect(r).toMatchObject({ status: 200, body: { ok: true } });
      expect(r.calls).toEqual([{ verb: "tools.owner", args: { ...act, by: "dashboard", key: KEY } }]);
    }
    for (const action of ["approve", "refuse", "unanswer"]) {
      for (const bad of [{ id: "say-it" }, { ...shown, version: 0 }, { ...shown, version: "2" }, { ...shown, version: 1.5 }, { ...shown, sha256: undefined }, { ...shown, sha256: "abc" }]) {
        const r = await post({ action, ...bad });
        expect(r.status).toBe(400);
        expect(r.calls).toEqual([]);
      }
      expect((await post({ action, ...shown }, { agent: true })).status).toBe(403);
    }
  });

  test("an agent, a missing token and a read-only dashboard are refused before the host hears of it", async () => {
    for (const o of [{ agent: true }, { over: { headers: { "x-cm-token": "" } } }, { over: { session: RO } }]) {
      const r = await post(archive, o);
      expect(r.status).toBe(403);
      expect(r.calls).toEqual([]);
    }
  });

  test("a bad body is refused", async () => {
    for (const bad of [null, {}, { action: "delete", id: "say-it" }, { action: "archive" }, { action: "archive", id: "../up" }, { action: "archive", id: 7 }]) {
      const r = await post(bad);
      expect(r.status).toBe(400);
      expect(r.calls).toEqual([]);
    }
  });

  test("the host's refusal is shown; no answer and errors are failures, a stopped host is 503", async () => {
    expect(await post(archive, { answer: () => ({ refused: "tool say-it has no version." }) })).toMatchObject({ status: 200, body: { refused: "tool say-it has no version." } });
    expect((await post(archive, { answer: () => null })).status).toBe(500);
    const down = await post(archive, { answer: () => { throw new HostDownError("the host is not running"); } });
    expect(down).toMatchObject({ status: 503, body: { action: "start-host" } });
    const failed = await post(archive, { answer: () => { throw new HostCallError(`no such key ${KEY}`, 403, "dashboard-only"); } });
    expect(failed).toMatchObject({ status: 403, body: { code: "dashboard-only" } });
  });
});

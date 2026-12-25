import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { toolsModule } from "../src/server/tools.api.ts";
import { seenPath } from "../src/tools/tools.seen.store.ts";
import type { ToolRow } from "../src/tools/tools.types.ts";
import { BASE, PORT, RO, RW, TOKEN } from "./claude.fixture.ts";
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

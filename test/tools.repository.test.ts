import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { usedNames } from "../src/db/tools.repository.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { RECENT_LIMIT, toolCalls, toolUse } from "../src/tools/tools.use.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();

const NOW = new Date("2026-12-25T00:00:00.000Z");
const config = parseConfig(JSON.stringify({ privateProjects: ["/work/secret"], hiddenProjects: ["/work/gone"] }), "config.json");

function seeded() {
  const db = openDb(join(home.app, "data.db"));
  const session = db.query("INSERT INTO sessions (id, project_cwd, main_agent) VALUES (?, ?, ?)");
  session.run("s1", "/work/shop", "manager");
  session.run("s2", "/work/secret/app", "manager");
  session.run("s3", "/work/gone", null);
  db.run("INSERT INTO agents (id, session_id, agent_type) VALUES ('a1', 's1', 'coder')");
  const call = db.query("INSERT INTO tool_calls (tool_use_id, message_id, session_id, agent_id, ts, name) VALUES (?, 'm', ?, ?, ?, ?)");
  call.run("t1", "s1", null, "2026-10-01T00:00:00.000Z", "Read");
  call.run("t2", "s1", "a1", "2026-12-20T00:00:00.000Z", "Read");
  call.run("t3", "s2", null, "2026-12-21T00:00:00.000Z", "Read");
  call.run("t4", "s3", null, "2026-12-22T00:00:00.000Z", "Read");
  call.run("t5", "s1", null, "2026-12-23T00:00:00.000Z", "mcp__other__thing");
  return { db, call };
}

describe("recorded tool use", () => {
  test("counts by agent and project, leaving private and hidden projects unnamed", () => {
    const { db } = seeded();
    const reply = toolUse(db, config, NOW);
    expect(reply.since).toBe("2026-10-01T00:00:00.000Z");
    expect(reply.tools.find((t) => t.name === "Read")).toEqual({
      name: "Read", total: 4, last30: 3, lastAt: "2026-12-22T00:00:00.000Z",
      byAgent: [{ name: "manager", n: 2 }, { name: "coder", n: 1 }, { name: "main", n: 1 }],
      byProject: [{ name: "shop", n: 2 }],
    });
    expect(usedNames(db).sort()).toEqual(["Read", "mcp__other__thing"]);
  });

  test("recent calls are newest first; a private or hidden call keeps no project and no session", () => {
    const { db } = seeded();
    expect(toolCalls(db, config, "Read")).toEqual([
      { at: "2026-12-22T00:00:00.000Z", agent: "main", project: "", session: "" },
      { at: "2026-12-21T00:00:00.000Z", agent: "manager", project: "", session: "" },
      { at: "2026-12-20T00:00:00.000Z", agent: "coder", project: "shop", session: "s1" },
      { at: "2026-10-01T00:00:00.000Z", agent: "manager", project: "shop", session: "s1" },
    ]);
    expect(toolCalls(db, config, "Read' OR 1=1 --")).toEqual([]);
  });

  test("recent calls stop at the limit; privacy mode shows no full path", () => {
    const { db, call } = seeded();
    for (let i = 0; i < RECENT_LIMIT + 5; i++) call.run(`x${i}`, "s1", null, `2026-12-24T00:00:${String(i).padStart(2, "0")}.000Z`, "Bash");
    expect(toolCalls(db, config, "Bash")).toHaveLength(RECENT_LIMIT);
    setPrivacy(true);
    try {
      // a folder outside HOME is named by privacy mode's stand-in, as on the other pages
      expect(toolCalls(db, config, "Bash")[0]!.project).toMatch(/^\[path [0-9a-f]{8}\]$/);
    } finally {
      setPrivacy(false);
    }
  });

  test("nothing recorded has no start date", () => {
    expect(toolUse(openDb(join(home.app, "empty.db")), config, NOW)).toEqual({ since: null, tools: [] });
  });
});

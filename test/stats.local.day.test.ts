import { expect, test } from "bun:test";
import { join } from "node:path";

// The zone is read once per process, so the query runs in a child started in UTC+8.
const SCRIPT = `
import { Database } from "bun:sqlite";
import { costByDayModel, usageBy } from ${JSON.stringify(join(import.meta.dir, "../src/db/stats.repository.ts"))};
const db = new Database(":memory:");
db.run("CREATE TABLE requests (session_id TEXT, agent_id TEXT, ts TEXT, model TEXT, requested_model TEXT, input INT, cache_5m INT, cache_1h INT, cache_read INT, output INT, cost_usd REAL)");
db.run("CREATE TABLE agents (id TEXT, agent_type TEXT)");
db.run("CREATE TABLE sessions (id TEXT, main_agent TEXT, project_cwd TEXT)");
// 07:00 and 09:00 local on 2026-12-26, then 23:30 local the day before.
for (const [ts, cost] of [["2026-12-25T23:00:00.000Z", 1], ["2026-12-26T01:00:00.000Z", 2], ["2026-12-25T15:30:00.000Z", 4]])
  db.run("INSERT INTO requests VALUES ('s', NULL, ?, 'm', NULL, 0, 0, 0, 0, 0, ?)", [ts, cost]);
const f = { since: "2026-12-01T00:00:00.000Z" };
console.log(JSON.stringify([costByDayModel(db, f, 10), usageBy(db, "day", f, 10).map((r) => [r.key, r.cost_usd]), costByDayModel(db, f, 1).map((r) => r.day)]));
`;

test("cost per day is grouped by the computer's local day, as the daily limit is", () => {
  const run = Bun.spawnSync([process.execPath, "-e", SCRIPT], { env: { ...process.env, TZ: "Asia/Makassar" } });
  expect(run.stderr.toString()).toBe("");
  expect(JSON.parse(run.stdout.toString())).toEqual([
    [{ day: "2026-12-26", model: "m", cost_usd: 3, requests: 2 }, { day: "2026-12-25", model: "m", cost_usd: 4, requests: 1 }],
    [["2026-12-26", 3], ["2026-12-25", 4]],
    ["2026-12-26"],
  ]);
});

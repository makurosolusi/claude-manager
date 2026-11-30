import { pair, pairCode } from "../src/server/devices.store.ts";

/** test-only: pairs a device and returns its id. */
export async function addPair(): Promise<string> {
  const { code } = await pairCode();
  const r = await pair(code, "Phone", "10.0.0.9");
  if (!r.ok) throw new Error(r.error);
  return r.device.id;
}

/** test-only: one session with one request per entry. */
export interface Seed { session: string; cwd: string; model?: string; cost?: number; ts?: string; agent?: string; tokens?: number }
export function seedUsage(db: import("bun:sqlite").Database, rows: Seed[]): void {
  rows.forEach((r, i) => {
    const ts = r.ts ?? new Date().toISOString();
    db.run("INSERT OR IGNORE INTO sessions (id, project_cwd, first_ts, last_ts) VALUES (?, ?, ?, ?)", [r.session, r.cwd, ts, ts]);
    if (r.agent) db.run("INSERT OR IGNORE INTO agents (id, session_id, agent_type) VALUES (?, ?, ?)", [`a-${r.agent}`, r.session, r.agent]);
    const n = r.tokens ?? 10;
    db.run(
      `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
       VALUES (?, ?, ?, ?, ?, ?, 2, 1, 4, 5, 0, 0, ?, 'test', 0)`,
      [`m${i}`, r.session, r.agent ? `a-${r.agent}` : null, ts, r.model ?? "claude-sonnet-5-5", n, r.cost ?? 1],
    );
  });
}

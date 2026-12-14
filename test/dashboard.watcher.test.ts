import { describe, expect, test } from "bun:test";
import { WATCHER_MANAGER_ID, WATCHER_MAX_PER_TICK, watcherTick } from "../src/commands/dashboard.watcher.tick.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { newRequest } from "../src/policy/policy.request.ts";
import { WATCH_MIN_DENIES, WATCH_WINDOW_MS } from "../src/policy/policy.request.review.ts";
import { writeRequests } from "../src/policy/policy.requests.store.ts";
import type { PolicyChange } from "../src/policy/policy.types.ts";
import type { HostCaller } from "../src/server/policy.requests.api.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
// Real clock: writeRequests() prunes answered requests older than 30d against new Date(), so a fixed date would age out.
const NOW = new Date();
const shell: PolicyChange = { row: "coder", capability: "shell", decision: "allow", before: "ask" };

function denies(n: number, role = "coder", cap = "shell", ageMs = 60_000) {
  const db = openDb(); // the temp home's data.db
  add(db, n, role, cap, ageMs);
  return db;
}
let seq = 0;
function add(db: ReturnType<typeof openDb>, n: number, role: string, cap: string, ageMs = 60_000) {
  for (let i = 0; i < n; i++) {
    db.run("INSERT INTO policy_decisions (line_hash, ts, role, tool, cap, decision, rule) VALUES (?, ?, ?, 'Bash', ?, 'ask', ?)",
      [`h${seq++}`, new Date(NOW.getTime() - ageMs).toISOString(), role, cap, `role:${role}.${cap}`]);
  }
}
function host(fail?: Error) {
  const sent: Array<{ verb: string; args: Record<string, unknown> }> = [];
  const call: HostCaller = async (req) => {
    sent.push(req as (typeof sent)[number]);
    if (fail) throw fail;
    return { status: "filed" };
  };
  return { sent, call };
}

describe("watcherTick", () => {
  test("files one request when a cell is blocked over the threshold", async () => {
    const { sent, call } = host();
    expect(await watcherTick(denies(WATCH_MIN_DENIES + 1), NOW, call)).toEqual({ filed: 1 });
    expect(sent).toEqual([{
      verb: "policy.request",
      args: {
        managerId: WATCHER_MANAGER_ID, changes: [{ row: "coder", capability: "shell", decision: "allow" }],
        reason: `coder was blocked ${WATCH_MIN_DENIES + 1} times on shell in 30 min`,
      },
    }]);
  });
  test("quiet under the threshold or outside the window", async () => {
    const { sent, call } = host();
    expect(await watcherTick(denies(WATCH_MIN_DENIES - 1), NOW, call)).toEqual({ filed: 0 });
    expect(await watcherTick(denies(9, "coder", "shell", WATCH_WINDOW_MS + 60_000), NOW, call)).toEqual({ filed: 0 });
    expect(sent).toEqual([]);
  });
  test("quiet while a request is pending or was just denied", async () => {
    const { sent, call } = host();
    writeRequests([newRequest({ changes: [shell], reason: "x" }, NOW)]);
    expect(await watcherTick(denies(5), NOW, call)).toEqual({ filed: 0 });
    writeRequests([{ ...newRequest({ changes: [shell], reason: "x" }, NOW), status: "denied", answeredAt: NOW.toISOString() }]);
    expect(await watcherTick(denies(5), NOW, call)).toEqual({ filed: 0 });
    expect(sent).toEqual([]);
  });
  test("host down → a warning, no throw", async () => {
    const { call } = host(new HostDownError("claude-manager host is not running"));
    const r = await watcherTick(denies(5), NOW, call);
    expect(r.filed).toBe(0);
    expect(r.warning).toContain("claude-manager host is not running");
  });
  test("a refused filing is a warning and the rest still go", async () => {
    const sent: string[] = [];
    const call: HostCaller = async (req) => {
      sent.push(String((req.args as { reason: string }).reason));
      if (sent.length === 1) throw new Error("unknown row");
      return { status: "filed" };
    };
    const db = denies(5, "coder", "shell");
    add(db, 4, "writer", "web");
    const r = await watcherTick(db, NOW, call);
    expect(r.filed).toBe(1);
    expect(r.warning).toContain("unknown row");
  });
  test("deny decisions are the owner's choice: never counted", async () => {
    const db = openDb();
    db.run("INSERT INTO policy_decisions (line_hash, ts, role, tool, cap, decision, rule) VALUES ('d1', ?, 'coder', 'Bash', 'shell', 'deny', 'role:coder.shell')",
      [new Date(NOW.getTime() - 60_000).toISOString()]);
    add(db, WATCH_MIN_DENIES - 1, "coder", "shell");
    const { sent, call } = host();
    expect(await watcherTick(db, NOW, call)).toEqual({ filed: 0 });
    expect(sent).toHaveLength(0);
  });
  test("files at most WATCHER_MAX_PER_TICK per tick, most blocked first", async () => {
    const db = denies(9, "coder", "shell");
    add(db, 8, "coder", "edit");
    add(db, 7, "writer", "web");
    add(db, 6, "writer", "test");
    const { sent, call } = host();
    expect(await watcherTick(db, NOW, call)).toEqual({ filed: WATCHER_MAX_PER_TICK });
    expect(sent.map((s) => (s.args.changes as PolicyChange[])[0]!.capability)).toEqual(["shell", "edit"]);
  });
});

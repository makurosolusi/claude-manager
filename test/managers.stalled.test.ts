import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openDb } from "../src/db/db.schema.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { AgentEntry } from "../src/managers/outside.sessions.ts";
import { STALE_AFTER_MS, STALL_AFTER_MS, writeBeat } from "../src/policy/heartbeat.ts";
import { outsideNow, resetAgentsCache, stalledWorkers } from "../src/server/managers.service.ts";
import { WorkerRow } from "../src/web/components/manager.session.worker.row.tsx";
import { OwnWorkSection } from "../src/web/components/managers.selfwork.section.tsx";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic beats in a temp CLAUDE_MANAGER_HOME.
useTempHome();
const NOW = Date.now();
const SESSION = "11111111-1111-4111-8111-111111111111";
let db: Database;
beforeEach(() => { db = openDb(); });
afterEach(() => { resetAgentsCache(); db.close(); });
const beat = (agent: string, ageMs: number, ev: "tool" | "stop" = "tool", session = SESSION) =>
  writeBeat(session, agent, { v: 1, ts: NOW - ageMs, ev, type: "wkr", tool: "Edit" });

describe("stalledWorkers", () => {
  test("counts only silent running workers", () => {
    beat("a1", STALL_AFTER_MS + 60_000);
    beat("a2", STALL_AFTER_MS + 60_000);
    beat("a3", 1_000);
    beat("a4", STALL_AFTER_MS + 60_000, "stop");
    beat("a5", STALE_AFTER_MS + 60_000); // lost stop beat: ended, not stalled
    expect(stalledWorkers(SESSION, NOW)).toBe(2);
  });
  test("an invalid session id is 0, and one unreadable row does not break the list", async () => {
    expect(stalledWorkers("../x", NOW)).toBe(0);
    const bad = "33333333-3333-4333-8333-333333333333";
    writeFileSync(join(process.env.CLAUDE_MANAGER_HOME!, "heartbeat"), "not a dir"); // every beat read now fails (ENOTDIR)
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    resetAgentsCache(async () => [{ sessionId: SESSION, id: "x", status: "busy" } satisfies AgentEntry, { sessionId: bad, id: "y", status: "busy" } satisfies AgentEntry]);
    const rows = await outsideNow(db, NOW);
    expect(rows.map((r) => r.stalledWorkers)).toEqual(rows.map(() => 0));
    expect(rows.length).toBeGreaterThan(0);
    expect(warn.mock.calls.some((c) => String(c[0]).includes("unreadable"))).toBe(true);
    warn.mockRestore();
  });
  test("no beats means zero", () => expect(stalledWorkers("22222222-2222-4222-8222-222222222222", NOW)).toBe(0));
  test("outsideNow puts the count on each row", async () => {
    beat("a1", STALL_AFTER_MS + 60_000);
    resetAgentsCache(async () => [{ sessionId: SESSION, id: "x", status: "busy" } satisfies AgentEntry]);
    const rows = await outsideNow(db, NOW);
    expect(rows.find((r) => r.sessionId === SESSION)?.stalledWorkers).toBe(1);
  });
});

const w = (over: Partial<WorkerView> = {}): WorkerView => ({
  taskId: "t1", agentId: "a1", type: "wkr-ui", description: "", status: "running", by: null,
  startedAt: new Date(NOW - 60 * 60_000).toISOString(), lastTool: null, unsafe: false, transcriptPath: null, ...over,
});
const row = (over: Partial<WorkerView>, readOnly = false) =>
  renderToStaticMarkup(createElement("ul", null, createElement(WorkerRow, { worker: w(over), readOnly, busy: false, onAct: () => {} })));

describe("worker row activity", () => {
  test("stalled shows the amber badge next to Stop and no last-activity line", () => {
    const h = row({ stalled: true, idleMin: 7, lastActiveAt: NOW - 7 * 60_000 });
    expect(h).toContain("Stalled · idle 7 min");
    expect(h).toContain("tone-warning");
    expect(h.indexOf(">Stop</button>")).toBeLessThan(h.indexOf("Stalled"));
    expect(h).not.toContain("Last activity");
  });
  test("read-only still shows the stalled badge", () => expect(row({ stalled: true, idleMin: 7 }, true)).toContain("Stalled · idle 7 min"));
  test("healthy shows relative last activity with the exact time as a tooltip", () => {
    const at = NOW - 2 * 60_000;
    const h = row({ lastActiveAt: at });
    expect(h).toMatch(/Last activity <time dateTime="[^"]+" title="[^"]+">[12]m ago<\/time>/);
    expect(h).toContain(new Date(at).toISOString());
    expect(h).not.toContain("Stalled");
  });
  test("no heartbeat and finished workers show neither", () => {
    expect(row({})).not.toContain("Last activity");
    expect(row({ status: "completed", stalled: true, lastActiveAt: NOW })).not.toContain("Stalled");
  });
});

describe("other-session row", () => {
  const others = (n: number) => [{ sessionId: SESSION, title: "Other", cwd: "/x/proj", source: "live", alive: true, status: "busy", agentId: null, lastTs: null, continueOptions: ["fork"], stalledWorkers: n }] as never;
  const html = (n: number) => renderToStaticMarkup(createElement(OwnWorkSection, { managers: [], others: others(n) }));
  test("shows the count and where to stop it, without a button", () => {
    const h = html(1);
    expect(h).toContain("1 worker stalled");
    expect(h).toContain("Its manager was told; stop it from that session");
    expect(h).not.toContain("<button");
    expect(html(2)).toContain("2 workers stalled");
  });
  test("nothing stalled shows no stalled text", () => expect(html(0)).not.toContain("stalled"));
  test("a row with no self-work data says so, in text", () => expect(html(0)).toContain("No manager activity yet."));
});

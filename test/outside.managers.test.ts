import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { outsideListText } from "../src/control/ops.text.ts";
import { openDb } from "../src/db/db.schema.ts";
import { outsideSessions, type AgentEntry } from "../src/managers/outside.sessions.ts";
import { outsideNow, resetAgentsCache } from "../src/server/managers.service.ts";
import { TERMINAL_TIP, TerminalManagers } from "../src/web/components/managers.terminal.list.tsx";
import { terminalManagers, type OtherRow } from "../src/web/lib/managers.attention.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = Date.parse("2026-12-02T12:00:00Z");

describe("outsideNow: a live manager the live window misses", () => {
  let db: Database;
  let entries: AgentEntry[] = [];
  beforeEach(() => {
    db = openDb();
    resetAgentsCache(async () => entries); // test-only runner
  });
  afterEach(() => {
    resetAgentsCache();
    db.close();
  });

  test("a source=agents session is a manager when its transcript says so, with today's cost", async () => {
    const old = new Date(NOW - 5 * 3_600_000).toISOString();
    db.run("INSERT INTO sessions (id, project_cwd, title, main_agent, last_ts) VALUES ('idle-mgr', '/w/openai-proxy', 'openai-proxy-f4', 'manager', ?)", [old]);
    db.run("INSERT INTO sessions (id, project_cwd, title, main_agent, last_ts) VALUES ('plain', '/w/p', 'plain', NULL, ?)", [old]);
    const req = (id: string, ts: string, cost: number) =>
      db.run("INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain) VALUES (?, 'idle-mgr', ?, 'm', 0, 0, 0, 0, 0, 0, 0, ?, 'v', 0)", [id, ts, cost]);
    req("m1", new Date(NOW - 60_000).toISOString(), 1.5);
    req("m2", new Date(NOW - 2 * 86_400_000).toISOString(), 9); // not today
    entries = [
      { id: "idle-mgr", sessionId: "idle-mgr", cwd: "/w/openai-proxy", status: "idle" },
      { id: "plain", sessionId: "plain", cwd: "/w/p", status: "busy" },
    ];
    const rows = await outsideNow(db, NOW);
    const mgr = rows.find((r) => r.sessionId === "idle-mgr")!;
    expect(mgr).toMatchObject({ source: "agents", kind: "manager", alive: true, status: "idle", title: "openai-proxy-f4", todayUsd: 1.5 });
    expect(rows.find((r) => r.sessionId === "plain")!.kind).toBe("session");
  });
});

describe("outsideSessions known agents", () => {
  test("without a db row an agents-only session stays a plain session", () => {
    const [r] = outsideSessions([], [{ id: "x", sessionId: "x", status: "busy" }], [], NOW);
    expect(r!.kind).toBe("session");
  });
});

const row = (id: string, over: Partial<OtherRow> = {}): OtherRow => ({
  sessionId: id, title: `t-${id}`, cwd: "/Users/me/makuro-space", source: "agents", alive: true, status: "busy", agentId: `ag-${id}`, lastTs: null,
  continueOptions: ["fork"], mainAgent: "manager", kind: "manager", workers: 2, todayUsd: 0.42, ...over,
});

describe("terminalManagers", () => {
  test("lists live outside managers once: no host-owned, no dead, no plain sessions", () => {
    const host = [{ id: "h" }] as never;
    const rows = terminalManagers([row("a"), row("h"), row("dead", { alive: false, source: "live" }), row("p", { kind: "session" })], host);
    expect(rows.map((o) => o.sessionId)).toEqual(["a"]);
  });
});

describe("TerminalManagers card", () => {
  const html = (canWrite: boolean) => renderToStaticMarkup(createElement(TerminalManagers, { rows: [row("a"), row("b", { source: "both", status: "idle" })], canWrite, busyId: null, fail: null, onContinue: () => {} }));
  test("shows the Terminal label, project, status, cost, workers and an Open link", () => {
    const h = html(false);
    expect(h).toContain("Terminal");
    expect(h).toContain("makuro-space");
    expect(h).toContain("Idle");
    expect(h).toContain("est. $0.42 today");
    expect(h).toContain("2 running");
    expect(h).toContain("#/sessions/a");
    expect(h).toContain(">Open<");
    expect(TERMINAL_TIP).toBe("Started in your terminal; claude-manager can watch it but not stop or resume it");
  });
  test("the section text no longer carries the Continue help; no Stop, Resume or Send", () => {
    const h = html(true);
    expect(h).toContain("control them in their terminal.");
    expect(h).not.toContain("Moves this session to the host so you can chat from any device. Close it in the terminal first.</p>");
    expect(h).not.toMatch(/>(Stop|Resume|Send)</);
    expect(h).toContain("Continue in dashboard");
  });
});

describe("managers outside text", () => {
  test("one line per session: id, status, project, folder, quoted title", () => {
    const text = outsideListText({ items: [{ sessionId: "2148836dabc", status: "busy", cwd: "/Users/me/makuro-space", title: "makuro-space-9f" }, { sessionId: "99999999zz", status: "idle", cwd: null, title: null }] });
    expect(text.split("\n")[0]).toBe('2148836d  busy  makuro-space  /Users/me/makuro-space  "makuro-space-9f"');
    expect(text.split("\n")[1]).toBe("99999999  idle  -             -");
    expect(outsideListText({ items: [] })).toBe("No live sessions outside the host.");
  });
});

import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openDb } from "../src/db/db.schema.ts";
import { stateCorruptWarning } from "../src/host/health.ts";
import { HostHealthStrip } from "../src/web/components/managers.host.health.tsx";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { allowlists, markActor } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { resetAgentsCache } from "../src/server/managers.service.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { ManagersView, type ManagersViewState } from "../src/web/components/managers.view.tsx";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
// test-only values
const PORT = 5758;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64);
const LOOP: WriteSession = { readOnly: false, token: TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", PORT) };
const WRITE_HEADERS = { origin: `http://${HOST}`, "x-cm-token": TOKEN, "content-type": "application/json", "sec-fetch-site": "same-origin" };
const WARNING = stateCorruptWarning("host.state.json.corrupt-1");

let db: Database;
let host: { stop(): void } | null = null;
const dismissed: string[] = [];
const HANDLERS: HostHandlers = {
  ping: () => ({ pid: process.pid, startedAt: "", uptimeMs: 1, managers: 0, version: "test", health: [WARNING] }),
  list: () => ({ managers: [] }),
  "health.dismiss": (a) => (dismissed.push(a.code as string), { dismissed: true }),
  "claude.update": () => (dismissed.push("claude.update"), { ok: true, before: "2.1.331", after: "2.1.335", binary: "/opt/x/bin/claude", other: { binary: "/Users/me/.local/bin/claude", version: "2.1.335" }, message: "Updated to 2.1.335.", output: "" }),
};

beforeEach(() => {
  db = openDb();
  dismissed.length = 0;
  resetAgentsCache();
  process.env.CLAUDE_MANAGER_CLAUDE_BIN = `${home.home}/no-claude`; // test-only: `claude agents` unavailable
  host = serveHost({ handlers: HANDLERS, log: () => {} });
});
afterEach(() => {
  host?.stop();
  host = null;
  db.close();
  delete process.env.CLAUDE_MANAGER_CLAUDE_BIN;
});

const server = { requestIP: () => ({ address: "127.0.0.1" }) } as unknown as Server<unknown>;
async function call(method: string, path: string, body?: unknown, session = LOOP) {
  const headers = { host: HOST, ...(method === "GET" ? {} : WRITE_HEADERS) };
  const r = new Request(`http://${HOST}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const inner = (x: Request) => handleRequest(x, db, PORT, undefined, session) ?? new Response("Not Found", { status: 404 });
  const res = await gatedFetch(inner, session.access!)(r, server);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("host warnings API", () => {
  test("GET /api/managers carries the host's ping warnings as hostHealth", async () => {
    const r = await call("GET", "/api/managers");
    expect(r.status).toBe(200);
    expect(r.body.hostHealth).toEqual([WARNING]);
  });

  test("POST /api/managers/host/dismiss sends health.dismiss with the code", async () => {
    const r = await call("POST", "/api/managers/host/dismiss", { code: "state-corrupt" });
    expect(r).toEqual({ status: 200, body: { dismissed: true } });
    expect(dismissed).toEqual(["state-corrupt"]);
  });

  test("a missing code is a 400, and a read-only dashboard is refused by the write guard", async () => {
    expect((await call("POST", "/api/managers/host/dismiss", {})).status).toBe(400);
    expect((await call("POST", "/api/managers/host/dismiss", { code: "x" }, { readOnly: true, token: null, access: LOOP.access })).status).toBe(403);
    expect(dismissed).toEqual([]);
  });
});

describe("Update Claude Code API", () => {
  test("POST /api/managers/host/claude-update runs the host's claude.update and returns its answer", async () => {
    const r = await call("POST", "/api/managers/host/claude-update", {});
    expect(r).toMatchObject({ status: 200, body: { ok: true, after: "2.1.335", message: "Updated to 2.1.335." } });
    expect(dismissed).toEqual(["claude.update"]);
    expect(r.body.binary).toBe("/opt/x/bin/claude");
  });

  test("privacy mode keeps every binary path out of the answer", async () => {
    setPrivacy(true);
    try {
      const r = await call("POST", "/api/managers/host/claude-update", {});
      expect(r.body).toMatchObject({ binary: null, other: { binary: "claude", version: "2.1.335" } });
      expect(JSON.stringify(r.body)).not.toContain("/");
    } finally {
      setPrivacy(false);
    }
  });

  test("a read-only dashboard and a request that is not from this computer are refused", async () => {
    expect((await call("POST", "/api/managers/host/claude-update", {}, { readOnly: true, token: null, access: LOOP.access })).status).toBe(403);
    const req = new Request(`http://${HOST}/api/managers/host/claude-update`, { method: "POST", headers: { host: HOST, ...WRITE_HEADERS }, body: "{}" });
    markActor(req, "manager:m1"); // an agent's call through MCP is never loopback
    const res = await handleRequest(req, db, PORT, undefined, LOOP)!;
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe("update Claude Code from the computer running the dashboard");
    expect(dismissed).toEqual([]);
  });
});

describe("host warnings strip", () => {
  const live = { data: { managers: [], others: [], max: 4, hostHealth: [WARNING] }, error: undefined, loading: false, connected: true, summaries: {}, health: {}, reload: () => {} };
  const noop = () => {};
  const props: ManagersViewState = {
    live, approvals: [], requests: [], deviceNames: {}, canWrite: true, readOnly: false, hostBusy: false, busyId: null, otherFail: null,
    onStartHost: noop, onNew: noop, onContinue: noop, onAnswered: noop, onDismiss: noop,
  };

  test("shows the message and a Dismiss button when writable", () => {
    const html = renderToStaticMarkup(createElement(ManagersView, props));
    expect(html).toContain("State file was corrupt; saved as host.state.json.corrupt-1");
    expect(html).toContain("Dismiss");
  });

  test("read-only mode shows the message without a button", () => {
    const html = renderToStaticMarkup(createElement(ManagersView, { ...props, canWrite: false, readOnly: true }));
    expect(html).toContain("State file was corrupt");
    expect(html).not.toContain("Dismiss");
  });

  test("an \"open\" notice links to its address, and shows no button without one", () => {
    const job = (args: Record<string, unknown>) => ({ code: "job:j1:created", severity: "info" as const, message: "A manager started a job.", primaryAction: { label: "Open job", verb: "open", args } });
    const strip = (args: Record<string, unknown>) => renderToStaticMarkup(createElement(HostHealthStrip, { warnings: [job(args)], canWrite: false }));
    expect(strip({ href: "#/jobs/j1" })).toContain('href="#/jobs/j1"');
    expect(strip({})).not.toContain("href=");
    expect(strip({})).not.toContain("undefined");
  });

  test("no warnings, no strip", () => {
    const empty = { ...live, data: { ...live.data, hostHealth: [] } };
    expect(renderToStaticMarkup(createElement(ManagersView, { ...props, live: empty }))).not.toContain("Host warnings");
  });
});

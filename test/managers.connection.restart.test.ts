import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { markActor } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { CONN_RESTART_REFUSED } from "../src/server/managers.connection.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

// POST /api/managers/:id/connection-restart: the health action "Restart when idle" / "Restart with <next>".
useTempHome();
const PORT = 5757;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only
const ID = "4b0cf840-1111-4222-8333-444455556666";
const RW: WriteSession = { readOnly: false, token: TOKEN };
const calls: { verb: string; args: Record<string, unknown> }[] = [];
const HANDLERS = {
  ping: () => ({ pid: process.pid, startedAt: "", uptimeMs: 1, managers: 1, version: "test" }),
  "connection.restart": (args: Record<string, unknown>) => {
    calls.push({ verb: "connection.restart", args });
    return { outcome: "pending" };
  },
} as unknown as HostHandlers;

let db: Database;
let host: { stop(): void } | null = null;
beforeEach(() => {
  db = openDb();
  calls.length = 0;
  host = serveHost({ handlers: HANDLERS, log: () => {} });
});
afterEach(() => {
  host?.stop();
  db.close();
});
const req = () => new Request(`http://${HOST}/api/managers/${ID}/connection-restart`, {
  method: "POST", headers: { host: HOST, origin: `http://${HOST}`, "x-cm-token": TOKEN, "content-type": "application/json" }, body: "{}",
});
const send = async (r: Request) => {
  const res = (await handleRequest(r, db, PORT, undefined, RW))!;
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("connection restart route", () => {
  test("the owner's click runs the host verb for that manager", async () => {
    expect(await send(req())).toEqual({ status: 200, body: { outcome: "pending" } });
    expect(calls).toEqual([{ verb: "connection.restart", args: { managerId: ID } }]);
  });

  test("an agent caller is refused and the host is not called", async () => {
    const r = req();
    markActor(r, "manager:m1");
    expect(await send(r)).toEqual({ status: 403, body: { error: CONN_RESTART_REFUSED } });
    expect(calls).toEqual([]);
  });

  test("host down answers 503 with the start-host action, not a crash", async () => {
    host?.stop();
    host = null;
    const r = await send(req());
    expect(r.status).toBe(503);
    expect(r.body.action).toBe("start-host");
  });
});

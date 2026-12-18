import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Server } from "bun";
import { CliError } from "../src/cli.error.ts";
import { openDb } from "../src/db/db.schema.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { routeIdAction } from "../src/server/managers.id.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

// test-only fixtures
const PORT = 5959;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64);
const ID = "4b0cf840-1111-4222-8333-444455556666";
const OTHER = "5c1df951-2222-4333-8444-555566667777";
const UUID = "6d2e0a62-3333-4444-8555-000000000000";
const LOOP: WriteSession = { readOnly: false, token: TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", PORT) };

const record = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: ID, cwd: "/tmp/p", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});

let db: Database;
let host: { stop(): void } | null = null;
const calls: { verb: string; args: Record<string, unknown> }[] = [];
let captureFails = false;
const rec = <R>(verb: string, result: R | ((args: Record<string, unknown>) => R)) => (args: Record<string, unknown>) => {
  calls.push({ verb, args });
  return typeof result === "function" ? (result as (a: Record<string, unknown>) => R)(args) : result;
};
const HANDLERS = {
  ping: () => ({ pid: process.pid, startedAt: "", uptimeMs: 1, managers: 1, version: "test" }),
  send: rec("send", { accepted: true }),
  "tasks.capture": rec("tasks.capture", () => {
    if (captureFails) throw new CliError("inbox is down");
    return { captured: true, id: 1 };
  }),
  callname: rec("callname", (a) => {
    if (a.managerId !== ID) throw new CliError(`unknown manager ${a.managerId}`, 1, "not_found");
    if (a.name === "taken") throw new CliError("callName: taken", 1, "conflict");
    return record({ callName: (a.name as string | null) ?? "kucing", animal: "kucing" });
  }),
} as unknown as HostHandlers;

beforeEach(() => {
  db = openDb();
  calls.length = 0;
  captureFails = false;
  host = serveHost({ handlers: HANDLERS, log: () => {} });
});
afterEach(() => {
  host?.stop();
  host = null;
  db.close();
});

const server = (ip: string) => ({ requestIP: () => ({ address: ip }) }) as unknown as Server<unknown>;
const HEADERS = { origin: `http://${HOST}`, "x-cm-token": TOKEN, "content-type": "application/json", "sec-fetch-site": "same-origin" };
async function post(path: string, body: unknown) {
  const r = new Request(`http://${HOST}${path}`, { method: "POST", headers: { host: HOST, ...HEADERS }, body: JSON.stringify(body) });
  const inner = (x: Request) => handleRequest(x, db, PORT, undefined, LOOP) ?? new Response("Not Found", { status: 404 });
  const res = await gatedFetch(inner, LOOP.access!)(r, server("127.0.0.1"));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const verbs = () => calls.map((c) => c.verb);

describe("managers API: call name", () => {
  test("POST /:id/callname → 200 record; null picks a new animal; 404 unknown; 409 taken; 400 bad body", async () => {
    const url = `/api/managers/${ID}/callname`;
    expect((await post(url, { name: "bagong" })).status).toBe(200);
    expect(calls.at(-1)).toEqual({ verb: "callname", args: { managerId: ID, name: "bagong", by: "loopback" } });
    expect((await post(url, { name: null })).body).toMatchObject({ callName: "kucing" });
    expect((await post(`/api/managers/${OTHER}/callname`, { name: "x" })).status).toBe(404);
    expect((await post(url, { name: "taken" })).status).toBe(409);
    calls.length = 0;
    for (const body of [{ name: 5 }, {}]) expect([JSON.stringify(body), (await post(url, body)).status]).toEqual([JSON.stringify(body), 400]);
    expect(calls).toEqual([]);
  });
});

describe("managers API: owner messages reach the task inbox", () => {
  test("an owner send is delivered, then captured with its uuid and the web channel", async () => {
    const r = await post(`/api/managers/${ID}/messages`, { text: "add a logout button", uuid: UUID });
    expect(r.status).toBe(202);
    expect(verbs()).toEqual(["send", "tasks.capture"]);
    expect(calls[1]!.args).toEqual({ managerId: ID, uuid: UUID, text: "add a logout button", channel: "web" });
  });

  test("question: true passes through so the host skips the row; a non-boolean is a 400 and sends nothing", async () => {
    await post(`/api/managers/${ID}/messages`, { text: "why is it slow", uuid: UUID, question: true });
    expect(calls[1]!.args).toMatchObject({ question: true });
    calls.length = 0;
    expect((await post(`/api/managers/${ID}/messages`, { text: "x", uuid: UUID, question: "yes" })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  test("a message from another manager or the host (not the owner) is never captured", async () => {
    const res = await routeIdAction(`/api/managers/${ID}/messages`, { text: "reviewer finding: fix the race", uuid: UUID }, "manager:abc", false);
    expect(res.status).toBe(202);
    expect(verbs()).toEqual(["send"]);
  });

  test("a failed capture is logged and the send still answers 202", async () => {
    captureFails = true;
    const err = spyOn(console, "error").mockImplementation(() => {});
    const r = await post(`/api/managers/${ID}/messages`, { text: "add a logout button", uuid: UUID });
    const logged = err.mock.calls.map((c) => String(c[0]));
    err.mockRestore();
    expect(r.status).toBe(202);
    expect(logged.some((l) => l.includes("capturing the owner message") && l.includes("inbox is down"))).toBe(true);
  });
});

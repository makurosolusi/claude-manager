import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config/config.store.ts";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { newRequest } from "../src/policy/policy.request.ts";
import { writeRequests } from "../src/policy/policy.requests.store.ts";
import { applyPreset } from "../src/policy/policy.service.ts";
import type { PolicyChange, PolicyRequest } from "../src/policy/policy.types.ts";
import { allowlists, checkAccess } from "../src/server/access.guard.ts";
import { DEVICE_COOKIE, pair, pairCode } from "../src/server/devices.store.ts";
import { type HostCaller, makePolicyRequestsModule } from "../src/server/policy.requests.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const shell: PolicyChange = { row: "coder", capability: "shell", decision: "allow", before: "ask" };
const db = undefined as never; // the module never touches the database

type Sent = { verb: string; args: Record<string, unknown> };
function fakeHost(reply: (req: Sent) => unknown = () => ({ status: "approved" })) {
  const sent: Sent[] = [];
  const call: HostCaller = async (req) => {
    sent.push(req as Sent);
    const out = reply(req as Sent);
    if (out instanceof Error) throw out;
    return out;
  };
  return { sent, mod: makePolicyRequestsModule(call) };
}

async function filed(changes: PolicyChange[] = [shell]): Promise<PolicyRequest> {
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => applyPreset(c, "balanced", "user"));
  const r: PolicyRequest = newRequest({ changes, reason: "blocked 3 times" }, new Date());
  writeRequests([r]);
  return r;
}

const post = (mod: ReturnType<typeof fakeHost>["mod"], id: string, body: unknown, over: { headers?: Record<string, string>; session?: WriteSession } = {}) =>
  mod.write(
    new Request(`${BASE}/api/policy/requests/${id}`, {
      method: "POST",
      headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers },
      body: JSON.stringify(body),
    }),
    db, `/api/policy/requests/${id}`, over.session ?? RW, PORT,
  );

describe("GET /api/policy/requests", () => {
  test("lists requests; a pending one carries its preview, read-only included", async () => {
    const r = await filed();
    const { mod } = fakeHost();
    const res = (await mod.read(db, new URL(`${BASE}/api/policy/requests`)))!;
    const { requests } = (await res.json()) as { requests: Array<PolicyRequest & { preview?: { cells: unknown[]; snapshotOnly: boolean } }> };
    expect(requests).toHaveLength(1);
    expect(requests[0]!.id).toBe(r.id);
    expect(requests[0]!.preview?.cells).toEqual([{ row: "coder", capability: "shell", before: "ask", after: "allow" }]);
    expect(requests[0]!.preview?.snapshotOnly).toBe(true);
  });
  test("no file → empty list; answered requests get no preview", async () => {
    const { mod } = fakeHost();
    expect(await (await mod.read(db, new URL(`${BASE}/api/policy/requests`)))!.json()).toEqual({ requests: [], total: 0, truncated: false });
    writeRequests([{ ...newRequest({ changes: [shell], reason: "x" }, new Date()), status: "denied", answeredAt: new Date().toISOString() }]);
    const { requests } = (await (await mod.read(db, new URL(`${BASE}/api/policy/requests`)))!.json()) as { requests: Array<{ preview?: unknown }> };
    expect(requests[0]!.preview).toBeUndefined();
  });
  test("250 pending requests: at most 200 returned (the newest), total 250, truncated", async () => {
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy((c) => applyPreset(c, "balanced", "user"));
    const base = Date.now();
    const many = Array.from({ length: 250 }, (_, i) => ({ ...newRequest({ changes: [shell], reason: `r${i}` }, new Date(base + i)), id: `p-${i}` }));
    writeRequests(many); // the store never caps pending; only the host's filing path does
    const { mod } = fakeHost();
    const body = (await (await mod.read(db, new URL(`${BASE}/api/policy/requests`)))!.json()) as { requests: Array<{ id: string; preview?: unknown }>; total: number; truncated: boolean };
    expect(body.requests.length).toBeLessThanOrEqual(200);
    expect(body.total).toBe(250);
    expect(body.truncated).toBe(true);
    expect(body.requests[0]!.id).toBe("p-50");
    expect(body.requests.at(-1)!.id).toBe("p-249");
    expect(body.requests.every((r) => r.preview !== undefined)).toBe(true);
  });
});

describe("POST /api/policy/requests/:id", () => {
  test("approve and deny are proxied with by = loopback on loopback and the note", async () => {
    const { sent, mod } = fakeHost();
    expect((await post(mod, "abc-1", { decision: "approve" })).status).toBe(200);
    expect((await post(mod, "abc-2", { decision: "deny", note: "not now" })).status).toBe(200);
    expect(sent).toEqual([
      { verb: "policy.answer", args: { id: "abc-1", decision: "approve", by: "loopback" } },
      { verb: "policy.answer", args: { id: "abc-2", decision: "deny", note: "not now", by: "loopback" } },
    ]);
  });
  test("a paired device answers under its id", async () => {
    const { token, device } = (await pair((await pairCode()).code, "Pixel", "192.168.1.9")) as { token: string; device: { id: string } };
    const access = allowlists({ allowedHosts: [], allowedOrigins: [] },"0.0.0.0", PORT);
    const headers = { cookie: `${DEVICE_COOKIE}=${token}`, origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" };
    const req = new Request(`${BASE}/api/policy/requests/abc-1`, { method: "POST", headers, body: JSON.stringify({ decision: "approve" }) });
    expect(checkAccess(req, "192.168.1.9", access, () => true)).toBeUndefined();
    const { sent, mod } = fakeHost();
    await mod.write(req, db, "/api/policy/requests/abc-1", RW, PORT);
    expect(sent[0]!.args.by).toBe(device.id);
  });
  test("host 409 and 404 pass through with their message", async () => {
    const { mod } = fakeHost(() => new HostCallError("policy changed since the request", 409));
    const res = await post(mod, "abc-1", { decision: "approve" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "policy changed since the request" });
    const missing = fakeHost(() => new HostCallError("no such request", 404));
    expect((await post(missing.mod, "abc-1", { decision: "deny" })).status).toBe(404);
  });
  test("host down → 503 with the start-host action", async () => {
    const { mod } = fakeHost(() => new HostDownError("claude-manager host is not running"));
    const res = await post(mod, "abc-1", { decision: "approve" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ action: "start-host" });
  });
  test("write guards: read-only 403, no token 403, foreign origin 403, wrong type 415", async () => {
    const { sent, mod } = fakeHost();
    expect((await post(mod, "abc-1", { decision: "approve" }, { session: RO })).status).toBe(403);
    expect((await post(mod, "abc-1", { decision: "approve" }, { headers: { "x-cm-token": "" } })).status).toBe(403);
    expect((await post(mod, "abc-1", { decision: "approve" }, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await post(mod, "abc-1", { decision: "approve" }, { headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect(sent).toEqual([]);
  });
  test("bad bodies are 400 and never reach the host", async () => {
    const { sent, mod } = fakeHost();
    for (const body of [{ decision: "maybe" }, [], { decision: "deny", note: 5 }, { decision: "deny", note: "x".repeat(501) }]) {
      expect((await post(mod, "abc-1", body)).status).toBe(400);
    }
    expect(sent).toEqual([]);
  });
  test("routing: only POST /:id is a write route", () => {
    const { mod } = fakeHost();
    expect(mod.isWrite("POST", "/api/policy/requests/abc-1")).toBe(true);
    expect(mod.isWrite("GET", "/api/policy/requests/abc-1")).toBe(false);
    expect(mod.isWrite("POST", "/api/policy/requests")).toBe(false);
    expect(mod.matches("/api/policy/requests")).toBe(true);
    expect(mod.matches("/api/policy/sleep")).toBe(false);
  });
});

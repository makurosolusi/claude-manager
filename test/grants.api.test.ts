import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config/config.store.ts";
import { delegatedUses } from "../src/db/policy.repository.ts";
import { openDb } from "../src/db/db.schema.ts";
import { appendApprovalAudit } from "../src/host/approvals.audit.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { applyPreset } from "../src/policy/policy.service.ts";
import { delegationOf } from "../src/policy/policy.delegation.ts";
import { makeGrantsModule } from "../src/server/grants.api.ts";
import type { HostCaller } from "../src/server/policy.requests.api.ts";
import { MAX_BODY_BYTES, type WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5758;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const NOW = new Date(2026, 10, 28, 12, 0, 0); // test-only, local noon
const HOUR = 3_600_000;
const M1 = "11111111-1111-4111-8111-111111111111"; // test-only
const M2 = "22222222-2222-4222-8222-222222222222"; // test-only
const iso = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR).toISOString();
const grant = (managerId: string, id: string, atHoursAgo: number) => ({
  managerId, id, agentType: "coder", caps: ["shell"], until: iso(-1), reason: "build", by: "manager", at: iso(atHoursAgo),
});
let n = 0;

async function setup() {
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => applyPreset(c, "balanced", "user"));
  const db = openDb();
  const add = (rule: string, hoursAgo: number, times: number) => {
    for (let i = 0; i < times; i++) db.run("INSERT INTO policy_decisions (line_hash, ts, role, tool, cap, decision, rule) VALUES (?, ?, 'coder', 'Bash', 'shell', 'allow', ?)", [`g${n++}`, iso(hoursAgo), rule]);
  };
  add("delegated:grant", 1, 3);
  add("delegated:grant", 30, 4); // yesterday
  add("balanced:x", 1, 5);
  // Audit: two grants today (one already expired), one yesterday, and a revoke today that is not a grant.
  const audit = (decision: "grant" | "revoke", hoursAgo: number, untilHoursAgo: number) =>
    appendApprovalAudit({ ts: iso(hoursAgo), approval_id: `a${n++}`, manager_id: M1, tool: `grants.${decision === "grant" ? "set" : "revoke"}`, kind: "grant", decision, by: "manager", latency_ms: 0, until: iso(untilHoursAgo) });
  audit("grant", 3, 2);
  audit("grant", 1, -1);
  audit("grant", 30, 29);
  audit("revoke", 1, -1);
  return db;
}

type Sent = { verb: string; args: Record<string, unknown> };
function fakeHost(grants = [grant(M1, "g1", 2), grant(M1, "g2", 40), grant(M2, "g3", 1)], down = false) {
  const sent: Sent[] = [];
  const call: HostCaller = async (r) => {
    const req = r as Sent;
    sent.push(req);
    if (down) throw new HostDownError("claude-manager host is not running");
    if (req.verb === "grants.list") return { grants };
    if (req.verb === "list") return { managers: [{ id: M1, cwd: "/work/alpha" }, { id: M2, cwd: "/work/beta" }] };
    return { revoked: req.args.all ? 2 : 1 };
  };
  return { sent, mod: makeGrantsModule(call, () => NOW) };
}
type Mod = ReturnType<typeof fakeHost>["mod"];

const get = async (mod: Mod, db: Database) => (await mod.read(db, new URL(`${BASE}/api/authority`)))!;
const write = (mod: Mod, db: Database, method: string, path: string, body?: unknown, over: { headers?: Record<string, string>; session?: WriteSession } = {}) =>
  mod.write(
    new Request(`${BASE}${path}`, {
      method,
      headers: { origin: BASE, "x-cm-token": TOKEN, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...over.headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    db, path, over.session ?? RW, PORT,
  );

describe("GET /api/authority", () => {
  test("returns the resolved delegation, grants with project names and today's counts; read-only included", async () => {
    const db = await setup();
    const { mod } = fakeHost();
    const body = (await (await get(mod, db)).json()) as Record<string, any>;
    expect(body.delegation).toEqual(delegationOf((await loadConfig()).policy));
    expect(body.hostDown).toBe(false);
    expect(body.policyEnabled).toBe(true);
    expect(body.grants.map((g: { project: string }) => g.project)).toEqual(["alpha", "alpha", "beta"]);
    expect(body.managers).toEqual([{ id: M1, project: "alpha" }, { id: M2, project: "beta" }]);
    expect(body.today).toEqual({ granted: 2, used: 3 }); // from the audit: the expired one counts, yesterday's and the revoke do not
    expect(delegatedUses(db, iso(48)).reduce((s, r) => s + r.count, 0)).toBe(7);
  });
  test("host down: 200 with no grants and hostDown", async () => {
    const db = await setup();
    const res = await get(fakeHost([], true).mod, db);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ grants: [], managers: [], hostDown: true, today: { granted: 2, used: 3 } }); // the audit needs no host
  });
  test("managers without grants are listed for the override dropdown", async () => {
    const db = await setup();
    const body = (await (await get(fakeHost([]).mod, db)).json()) as { grants: unknown[]; managers: unknown[] };
    expect([body.grants, body.managers]).toEqual([[], [{ id: M1, project: "alpha" }, { id: M2, project: "beta" }]]);
  });
  test("routing", () => {
    const { mod } = fakeHost();
    expect(mod.isWrite("PUT", "/api/authority/delegation")).toBe(true);
    expect(mod.isWrite("DELETE", `/api/authority/grants/${M1}/g1`)).toBe(true);
    expect(mod.isWrite("DELETE", "/api/authority/grants")).toBe(true);
    expect(mod.isWrite("GET", "/api/authority")).toBe(false);
    expect(mod.isWrite("PUT", "/api/authority")).toBe(false);
  });
});

describe("PUT /api/authority/delegation", () => {
  const put = (mod: Mod, db: Database, body: unknown, etag?: string) =>
    write(mod, db, "PUT", "/api/authority/delegation", body, { headers: etag ? { "if-match": etag } : {} });
  const etagOf = async (mod: Mod, db: Database) => ((await (await get(mod, db)).json()) as { etag: string }).etag;

  test("saves a partial change and returns the resolved scope", async () => {
    const db = await setup();
    const { mod } = fakeHost();
    const res = await put(mod, db, { caps: ["read", "edit"], maxTtlMin: 30 }, await etagOf(mod, db));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { delegation: unknown }).delegation).toMatchObject({ enabled: true, caps: ["read", "edit"], maxTtlMin: 30 });
    expect(delegationOf((await loadConfig()).policy).caps).toEqual(["read", "edit"]);
  });
  test("needs If-Match (428) and a current etag (412)", async () => {
    const db = await setup();
    const { mod } = fakeHost();
    expect((await put(mod, db, { maxTtlMin: 30 })).status).toBe(428);
    expect((await put(mod, db, { maxTtlMin: 30 }, "stale")).status).toBe(412);
  });
  test("validation errors are 400 and nothing is written", async () => {
    const db = await setup();
    const { mod } = fakeHost();
    const etag = await etagOf(mod, db);
    for (const b of [[], { caps: ["push"] }, { caps: ["nope"] }, { maxTtlMin: 0 }, { maxTtlMin: 99999 }, { enabled: "yes" }, { bogus: 1 }, { managers: { "../x": ["read"] } }]) {
      expect((await put(mod, db, b, etag)).status).toBe(400);
    }
    expect(delegationOf((await loadConfig()).policy).maxTtlMin).toBe(720);
  });
  test("guards: read-only 403, no token 403, foreign origin 403, wrong type 415", async () => {
    const db = await setup();
    const { mod } = fakeHost();
    const h = { "if-match": "x" };
    expect((await write(mod, db, "PUT", "/api/authority/delegation", {}, { session: RO, headers: h })).status).toBe(403);
    expect((await write(mod, db, "PUT", "/api/authority/delegation", {}, { headers: { ...h, "x-cm-token": "" } })).status).toBe(403);
    expect((await write(mod, db, "PUT", "/api/authority/delegation", {}, { headers: { ...h, origin: "http://evil.example" } })).status).toBe(403);
    expect((await write(mod, db, "PUT", "/api/authority/delegation", {}, { headers: { ...h, "content-type": "text/plain" } })).status).toBe(415);
  });
});

describe("DELETE /api/authority/grants", () => {
  test("one grant goes to grants.revoke as the owner", async () => {
    const db = await setup();
    const { sent, mod } = fakeHost();
    const res = await write(mod, db, "DELETE", `/api/authority/grants/${M1}/g1`);
    expect(await res.json()).toEqual({ revoked: 1 });
    expect(sent).toEqual([{ verb: "grants.revoke", args: { managerId: M1, id: "g1", by: "owner:loopback" } }]);
  });
  test("all needs confirm, then revokes every manager", async () => {
    const db = await setup();
    const { sent, mod } = fakeHost();
    expect((await write(mod, db, "DELETE", "/api/authority/grants")).status).toBe(400);
    expect((await write(mod, db, "DELETE", "/api/authority/grants", { confirm: false })).status).toBe(400);
    // A body over the cap is read no further than MAX_BODY_BYTES and counts as no confirm.
    expect((await write(mod, db, "DELETE", "/api/authority/grants", { confirm: true, pad: "x".repeat(MAX_BODY_BYTES) })).status).toBe(400);
    expect(sent).toEqual([]);
    const res = await write(mod, db, "DELETE", "/api/authority/grants", { confirm: true });
    expect(await res.json()).toEqual({ revoked: 4 });
    expect(sent.filter((s) => s.verb === "grants.revoke").map((s) => s.args)).toEqual([
      { managerId: M1, all: true, by: "owner:loopback" }, { managerId: M2, all: true, by: "owner:loopback" },
    ]);
  });
  test("host down is 503 with start-host; bad manager id is 400; guards hold", async () => {
    const db = await setup();
    const down = await write(fakeHost([], true).mod, db, "DELETE", `/api/authority/grants/${M1}/g1`);
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ action: "start-host" });
    const { sent, mod } = fakeHost();
    expect((await write(mod, db, "DELETE", "/api/authority/grants/bad%20id/g1")).status).toBe(400);
    expect((await write(mod, db, "DELETE", `/api/authority/grants/${M1}/g1`, undefined, { session: RO })).status).toBe(403);
    expect((await write(mod, db, "DELETE", `/api/authority/grants/${M1}/g1`, undefined, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await write(mod, db, "DELETE", "/api/authority/grants", { confirm: true }, { headers: { "x-cm-token": "nope" } })).status).toBe(403);
    expect(sent).toEqual([]);
  });
});

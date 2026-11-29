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
import { writeOverlays } from "../src/policy/policy.overlays.ts";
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
const iso = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR).toISOString();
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
function fakeHost(down = false) {
  const sent: Sent[] = [];
  const call: HostCaller = async (r) => {
    const req = r as Sent;
    sent.push(req);
    if (down) throw new HostDownError("claude-manager host is not running");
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
  test("returns the delegation, the active overlays from the file and today's counts, without the host", async () => {
    const db = await setup();
    writeOverlays([
      { id: "o1", row: "coder", cap: "shell", until: iso(-1), by: `manager:${M1}` },
      { id: "old", row: "coder", cap: "web", until: iso(1), by: "owner" },
    ], new Date(NOW.getTime() - 2 * HOUR));
    const res = await get(fakeHost(true).mod, db);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.delegation).toEqual(delegationOf((await loadConfig()).policy));
    expect(body.policyEnabled).toBe(true);
    expect(body.overlays.map((o: { id: string }) => o.id)).toEqual(["o1"]);
    expect(body.today).toEqual({ granted: 2, used: 3 }); // from the audit: the expired one counts, yesterday's and the revoke do not
    expect(delegatedUses(db, iso(48)).reduce((s, r) => s + r.count, 0)).toBe(7);
  });
  test("routing", () => {
    const { mod } = fakeHost();
    expect(mod.isWrite("PUT", "/api/authority/delegation")).toBe(true);
    expect(mod.isWrite("DELETE", "/api/authority/grants/o1")).toBe(true);
    expect(mod.isWrite("DELETE", "/api/authority/grants")).toBe(true);
    expect(mod.isWrite("GET", "/api/authority")).toBe(false);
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
    expect(((await res.json()) as { delegation: unknown }).delegation).toEqual({ caps: ["read", "edit"], maxTtlMin: 30 });
    expect(delegationOf((await loadConfig()).policy).caps).toEqual(["read", "edit"]);
  });
  test("the returned etag is the one of the config just written, and the next PUT accepts it", async () => {
    const db = await setup();
    const { mod } = fakeHost();
    const res = await put(mod, db, { maxTtlMin: 30 }, await etagOf(mod, db));
    const { etag } = (await res.json()) as { etag: string };
    expect(etag).toBe(await etagOf(mod, db));
    expect((await put(mod, db, { maxTtlMin: 45 }, etag)).status).toBe(200);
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
    for (const b of [[], { caps: ["nope"] }, { maxTtlMin: 0 }, { maxTtlMin: 1441 }, { bogus: 1 }, { managers: { m: ["read"] } }]) {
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
  test("one overlay goes to grants.revoke as the owner", async () => {
    const db = await setup();
    const { sent, mod } = fakeHost();
    expect(await (await write(mod, db, "DELETE", "/api/authority/grants/o1")).json()).toEqual({ revoked: 1 });
    expect(sent).toEqual([{ verb: "grants.revoke", args: { id: "o1", by: "owner:loopback" } }]);
  });
  test("all needs confirm, then revokes everything in one call", async () => {
    const db = await setup();
    const { sent, mod } = fakeHost();
    expect((await write(mod, db, "DELETE", "/api/authority/grants")).status).toBe(400);
    expect((await write(mod, db, "DELETE", "/api/authority/grants", { confirm: true, pad: "x".repeat(MAX_BODY_BYTES) })).status).toBe(400);
    expect(await (await write(mod, db, "DELETE", "/api/authority/grants", { confirm: true })).json()).toEqual({ revoked: 2 });
    expect(sent).toEqual([{ verb: "grants.revoke", args: { all: true, by: "owner:loopback" } }]);
  });
  test("host down is 503 with start-host; guards hold", async () => {
    const db = await setup();
    const down = await write(fakeHost(true).mod, db, "DELETE", "/api/authority/grants/o1");
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ action: "start-host" });
    const { sent, mod } = fakeHost();
    expect((await write(mod, db, "DELETE", "/api/authority/grants/o1", undefined, { session: RO })).status).toBe(403);
    expect((await write(mod, db, "DELETE", "/api/authority/grants/o1", undefined, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect(sent).toEqual([]);
  });
});

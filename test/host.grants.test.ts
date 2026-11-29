import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CliError } from "../src/cli.error.ts";
import type { Config } from "../src/config/config.store.ts";
import { renderAuditLine, type ApprovalAuditLine } from "../src/host/approvals.audit.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import { GRANT_CAPS_MAX, GRANT_REASON_MAX, GRANTS_ACTIVE_MAX, GRANTS_PER_HOUR, HostGrants, POLICY_OFF } from "../src/host/host.grants.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { GRANTS_MAX_CHARS, grantsPath, GRANTS_VERSION } from "../src/policy/policy.grants.ts";
import type { Capability, DelegationConfig } from "../src/policy/policy.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const M1 = "m1-session"; // test-only
const M2 = "m2-session"; // test-only
const START = new Date("2026-11-29T10:00:00.000Z");

function setup(o: { delegation?: Partial<DelegationConfig>; managers?: string[]; policyOff?: boolean } = {}) {
  const events: HostEvent[] = [];
  const audits: ApprovalAuditLine[] = [];
  const logs: string[] = [];
  const clock = { now: START };
  const grants = new HostGrants({
    loadConfig: () => ({ policy: { enabled: !o.policyOff, ...(o.delegation ? { delegation: o.delegation } : {}) } } as unknown as Config),
    managers: () => o.managers ?? [M1, M2],
    emit: (e) => void events.push(e),
    log: (l) => void logs.push(l),
    audit: (l) => (audits.push(l), null),
    now: () => clock.now,
  });
  const set = (extra: Record<string, unknown> = {}) => grants.set({ managerId: M1, agentType: "coder", caps: ["shell"], reason: "tests need bun", ...extra });
  return { grants, events, audits, logs, clock, set };
}

async function status(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof CliError) return err.reason;
    throw err;
  }
  throw new Error("expected a CliError");
}

const minutes = (n: number) => n * 60_000;

describe("grants.set", () => {
  test("stores the grant with the default TTL, by the manager, and pushes a grants event", async () => {
    const s = setup();
    const { grant } = await s.set();
    expect(grant).toMatchObject({ agentType: "coder", caps: ["shell"], reason: "tests need bun", by: `manager:${M1}`, at: START.toISOString() });
    expect(Date.parse(grant.until) - START.getTime()).toBe(minutes(120));
    const file = JSON.parse(readFileSync(grantsPath(M1), "utf8"));
    expect(file).toEqual({ version: GRANTS_VERSION, grants: [grant] });
    expect(s.events).toEqual([{ type: "grants", managerId: M1 }]);
  });

  test('"mcp" means the manager; the owner passes owner:<device>; anything else is a 400', async () => {
    const s = setup();
    expect((await s.set({ by: "mcp" })).grant.by).toBe(`manager:${M1}`);
    expect((await s.set({ by: "owner:dev-1" })).grant.by).toBe("owner:dev-1");
    expect((await s.set({ by: "owner" })).grant.by).toBe("owner");
    expect(await status(s.set({ by: `manager:${M2}` }))).toBe("invalid");
  });

  test("the policy off is a 409 telling the manager grants have no effect; nothing is written", async () => {
    const s = setup({ policyOff: true });
    const err = await s.set().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("conflict");
    expect((err as CliError).message).toBe(POLICY_OFF);
    expect(POLICY_OFF).toBe("the policy is off, so grants have no effect; ask the owner to turn the policy on");
    expect(existsSync(grantsPath(M1))).toBe(false);
    expect(s.audits).toEqual([]);
  });

  test("a capability outside the delegated scope is a 400", async () => {
    const s = setup({ delegation: { caps: ["read", "edit"] } });
    expect(await status(s.set({ caps: ["shell"] }))).toBe("invalid");
    expect(await s.set({ caps: ["shell"] }).catch((e: Error) => e.message)).toBe("outside the delegated scope: shell; ask the owner with request_policy_change (permanent: true)");
    expect(await status(setup({ delegation: { enabled: false } }).set({ caps: ["read"] }))).toBe("invalid");
    const narrowed = setup({ delegation: { managers: { [M1]: ["read"] } } });
    expect(await status(narrowed.set({ caps: ["edit"] }))).toBe("invalid");
    expect((await narrowed.set({ caps: ["read"] })).grant.caps).toEqual(["read"]);
    expect(existsSync(grantsPath(M2))).toBe(false);
  });

  test("push is accepted while delegation is on (the hook honours it in bypass only), never when it is off", async () => {
    expect((await setup().set({ caps: ["push"] })).grant.caps).toEqual(["push"]);
    expect(await status(setup({ delegation: { enabled: false } }).set({ caps: ["push"] }))).toBe("invalid");
  });

  test("the owner's session and the manager row are reserved: 400", async () => {
    const s = setup();
    expect(await status(s.set({ agentType: "main" }))).toBe("invalid");
    expect(await status(s.set({ agentType: "manager" }))).toBe("invalid");
  });

  test("bad caps, reason or agent names are a 400", async () => {
    const s = setup();
    for (const extra of [{ caps: [] }, { caps: ["fly"] }, { caps: ["read", "read"] }, { reason: " " }, { reason: "x".repeat(301) }, { agentType: "a b" }, { agentId: "" }]) {
      expect(await status(s.set(extra))).toBe("invalid");
    }
  });

  test(`at most ${GRANT_CAPS_MAX} caps per grant, enforced by the host (not only the MCP tool)`, async () => {
    const s = setup();
    const five: Capability[] = ["read", "edit", "test", "shell", "web"];
    expect(await s.set({ caps: five }).catch((e: Error) => e.message)).toBe(`caps must list 1 to ${GRANT_CAPS_MAX} capabilities`);
    expect(existsSync(grantsPath(M1))).toBe(false);
    expect((await s.set({ caps: five.slice(0, GRANT_CAPS_MAX) })).grant.caps).toEqual(five.slice(0, GRANT_CAPS_MAX));
  });

  test("TTL: capped by maxTtlMin, a default above it falls to it", async () => {
    const s = setup({ delegation: { maxTtlMin: 60 } });
    expect(await status(s.set({ ttlMin: 61 }))).toBe("invalid");
    expect(await status(s.set({ ttlMin: 0 }))).toBe("invalid");
    const { grant } = await s.set();
    expect(Date.parse(grant.until) - START.getTime()).toBe(minutes(60));
    expect(Date.parse((await s.set({ ttlMin: 30 })).grant.until) - START.getTime()).toBe(minutes(30));
  });

  test(`rate limit: ${GRANTS_PER_HOUR} per hour per manager is a 409, and the window rolls`, async () => {
    const s = setup();
    for (let i = 0; i < GRANTS_PER_HOUR; i++) {
      await s.set({ ttlMin: 5 });
      await s.grants.revoke({ managerId: M1, all: true }); // revoking frees the active slot, not the hourly budget
      s.clock.now = new Date(s.clock.now.getTime() + 1000);
    }
    expect(await status(s.set())).toBe("conflict");
    expect((await s.grants.set({ managerId: M2, agentType: "coder", caps: ["read"], reason: "other manager" })).grant.agentType).toBe("coder");
    s.clock.now = new Date(START.getTime() + minutes(61));
    expect((await s.set()).grant.caps).toEqual(["shell"]);
  });

  test(`at most ${GRANTS_ACTIVE_MAX} active grants: 409; expired ones don't count`, async () => {
    const s = setup();
    for (let i = 0; i < GRANTS_ACTIVE_MAX; i++) await s.set({ ttlMin: 10 });
    expect(await status(s.set())).toBe("conflict");
    s.clock.now = new Date(START.getTime() + minutes(11));
    await s.set();
    expect(s.grants.list({ managerId: M1 }).grants).toHaveLength(1);
  });

  test(`${GRANTS_ACTIVE_MAX} grants with the longest names and escape-heavy reasons always fit the file cap`, async () => {
    const s = setup();
    // One escaped quote costs 2 characters, a control character 6: the reason limit counts them as stored.
    expect(await status(s.set({ reason: '"'.repeat(GRANT_REASON_MAX / 2 + 1) }))).toBe("invalid");
    expect(await status(s.set({ reason: `${"\u0001".repeat(51)}` }))).toBe("invalid");
    const caps = ["agents", "shell", "read", "edit"]; // the GRANT_CAPS_MAX longest names
    const reasons = ['"'.repeat(GRANT_REASON_MAX / 2), "\u0001".repeat(GRANT_REASON_MAX / 6), "r".repeat(GRANT_REASON_MAX)];
    for (let i = 0; i < GRANTS_ACTIVE_MAX; i++) {
      await s.set({ agentType: "t".repeat(40), agentId: `${i}`.padEnd(40, "a"), caps, by: `owner:${"d".repeat(64)}`, reason: reasons[i % 3] });
    }
    const text = readFileSync(grantsPath(M1), "utf8");
    expect(text.length).toBeLessThanOrEqual(GRANTS_MAX_CHARS);
    expect(s.grants.list({ managerId: M1 }).grants).toHaveLength(GRANTS_ACTIVE_MAX);
  });

  test("unknown manager is a 404", async () => {
    const s = setup();
    expect(await status(s.grants.set({ managerId: "nobody", agentType: "coder", caps: ["read"], reason: "x" }))).toBe("not_found");
    expect(await status(s.grants.set({ managerId: "../x", agentType: "coder", caps: ["read"], reason: "x" }))).toBe("not_found");
    expect(await status(s.grants.revoke({ managerId: "nobody", all: true }))).toBe("not_found");
    expect(() => s.grants.list({ managerId: "nobody" })).toThrow(CliError);
  });

  test("concurrent sets go through one queue: none is lost", async () => {
    const s = setup();
    await Promise.all(Array.from({ length: 8 }, (_, i) => s.set({ agentId: `a${i}` })));
    expect(s.grants.list({ managerId: M1 }).grants.map((g) => g.agentId).sort()).toEqual(["a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7"]);
  });

  test("the file is 0600 in a 0700 dir, written atomically (no temp file left)", async () => {
    const s = setup();
    await s.set();
    expect(statSync(grantsPath(M1)).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(grantsPath(M1))).mode & 0o777).toBe(0o700);
    expect(readdirSync(dirname(grantsPath(M1)))).toEqual([`${M1}.json`]);
  });
});

describe("grants.list", () => {
  test("per manager and, without managerId, every manager; expired grants are left out and pruned on the next write", async () => {
    const s = setup();
    await s.set({ ttlMin: 5 });
    const keep = (await s.set({ ttlMin: 60 })).grant;
    const other = (await s.grants.set({ managerId: M2, agentType: "tester", caps: ["test"], reason: "run tests" })).grant;
    expect(s.grants.list({ managerId: M1 }).grants).toHaveLength(2);
    s.clock.now = new Date(START.getTime() + minutes(6));
    expect(s.grants.list({ managerId: M1 }).grants).toEqual([{ ...keep, managerId: M1 }]);
    expect(s.grants.list({}).grants).toEqual([{ ...keep, managerId: M1 }, { ...other, managerId: M2 }]);
    await s.set({ agentType: "reviewer" });
    expect(JSON.parse(readFileSync(grantsPath(M1), "utf8")).grants.map((g: { agentType: string }) => g.agentType)).toEqual(["coder", "reviewer"]);
  });

  test("a malformed file reads as no grant and is replaced on the next write", async () => {
    const s = setup();
    mkdirSync(dirname(grantsPath(M1)), { recursive: true });
    writeFileSync(grantsPath(M1), "{not json");
    expect(s.grants.list({ managerId: M1 }).grants).toEqual([]);
    await s.set();
    expect(s.grants.list({ managerId: M1 }).grants).toHaveLength(1);
  });
});

describe("grants.revoke", () => {
  test("one by id: 404 for an unknown id; the last one removes the file", async () => {
    const s = setup();
    const a = (await s.set()).grant;
    const b = (await s.set({ agentType: "tester" })).grant;
    expect(await status(s.grants.revoke({ managerId: M1, id: "missing" }))).toBe("not_found");
    expect(await s.grants.revoke({ managerId: M1, id: a.id })).toEqual({ revoked: 1 });
    expect(s.grants.list({ managerId: M1 }).grants.map((g) => g.id)).toEqual([b.id]);
    expect(await s.grants.revoke({ managerId: M1, id: b.id, by: "owner:dev-1" })).toEqual({ revoked: 1 });
    expect(existsSync(grantsPath(M1))).toBe(false);
    expect(s.events.filter((e) => e.type === "grants")).toHaveLength(4);
  });

  test("all: every active grant; needs exactly one of id and all", async () => {
    const s = setup();
    await s.set();
    await s.set({ agentType: "tester" });
    expect(await status(s.grants.revoke({ managerId: M1 }))).toBe("invalid");
    expect(await status(s.grants.revoke({ managerId: M1, id: "x", all: true }))).toBe("invalid");
    expect(await s.grants.revoke({ managerId: M1, all: true, by: "owner:dev-1" })).toEqual({ revoked: 2 });
    expect(await s.grants.revoke({ managerId: M1, all: true })).toEqual({ revoked: 0 });
    expect(s.grants.list({}).grants).toEqual([]);
  });
});

describe("grant audit", () => {
  test("every set and revoke is one grant line, without worker output", async () => {
    const s = setup();
    const g = (await s.set({ agentId: "agent-7", caps: ["shell", "test"] })).grant;
    await s.grants.revoke({ managerId: M1, id: g.id, by: "owner:dev-1" });
    expect(s.audits).toEqual([
      {
        ts: START.toISOString(), approval_id: g.id, manager_id: M1, tool: "grants.set", kind: "grant", decision: "grant", by: `manager:${M1}`,
        latency_ms: 0, agent_type: "coder", agent_id: "agent-7", caps: ["shell", "test"], until: g.until, reason: "tests need bun",
      },
      expect.objectContaining({ tool: "grants.revoke", decision: "revoke", by: "owner:dev-1", approval_id: g.id }),
    ]);
  });

  test("the rendered line caps the reason and stays under the line limit", () => {
    const line = renderAuditLine({
      ts: START.toISOString(), approval_id: crypto.randomUUID(), manager_id: crypto.randomUUID(), tool: "grants.set", kind: "grant", decision: "grant",
      by: `owner:${crypto.randomUUID()}`, latency_ms: 0, agent_type: "t".repeat(40), agent_id: "a".repeat(40),
      caps: ["read", "edit", "test", "shell", "web", "mcp", "git", "agents", "push"], until: START.toISOString(), reason: `say "hi"\n${"r".repeat(400)}`,
    });
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(512); // the JSON stays under the limit; the newline ends it
    const parsed = JSON.parse(line);
    expect(parsed.reason.startsWith('say ?hi??r')).toBe(true);
    expect(parsed.reason.length).toBeLessThanOrEqual(120);
  });
});

describe("dispatch", () => {
  const manager = { id: M1 } as ManagerRecord;
  const registry = { forget: async () => undefined, status: () => ({ manager }) } as unknown as ManagerRegistry;
  const ctx = {} as HandlerContext;

  test("serves the grants verbs; forget deletes the manager's grants file", async () => {
    const s = setup();
    const h = buildHandlers({ registry, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null, grants: s.grants });
    const { grant } = await h["grants.set"]!({ managerId: M1, agentType: "coder", caps: ["read"], reason: "read the repo" }, ctx);
    expect((await h["grants.list"]!({}, ctx)).grants).toEqual([{ ...grant, managerId: M1 }]);
    expect(await h.forget!({ managerId: M1 }, ctx)).toEqual({ forgotten: true });
    expect(existsSync(grantsPath(M1))).toBe(false);
    expect(s.events.at(-1)).toEqual({ type: "grants", managerId: M1 });
  });

  test("the grants event goes to every subscriber, like the inbox", () => {
    const subs = new Subscribers();
    const got: string[] = [];
    subs.add(M1, () => void got.push("m1"));
    subs.add(M2, () => void got.push("m2"));
    subs.emit({ type: "grants", managerId: M1 });
    expect(got.sort()).toEqual(["m1", "m2"]);
  });
});

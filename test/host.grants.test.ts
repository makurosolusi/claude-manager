import { describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import type { Config } from "../src/config/config.store.ts";
import type { ApprovalAuditLine } from "../src/host/approvals.audit.ts";
import { HostGrants, mainSessionRows, POLICY_OFF } from "../src/host/host.grants.ts";
import { loadManifest, saveManifest } from "../src/install/install.manifest.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { nodePolicyFs } from "../src/policy/policy.eval.paths.ts";
import { readOverlays, writeOverlays } from "../src/policy/policy.overlays.ts";
import type { DelegationConfig } from "../src/policy/policy.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const M1 = "m1-session"; // test-only
const M2 = "m2-session"; // test-only
const START = new Date("2026-11-29T10:00:00.000Z"); // test-only

function setup(o: { delegation?: Partial<DelegationConfig>; policyOff?: boolean; agents?: Record<string, string> } = {}) {
  const events: HostEvent[] = [];
  const audits: ApprovalAuditLine[] = [];
  const grants = new HostGrants({
    loadConfig: () => ({ policy: { enabled: !o.policyOff, ...(o.delegation ? { delegation: o.delegation } : {}) } } as unknown as Config),
    managers: () => [M1, M2],
    agentOf: (id) => o.agents?.[id],
    emit: (e) => void events.push(e),
    log: () => undefined,
    audit: (l) => (audits.push(l), null),
    now: () => START,
  });
  const set = (extra: Record<string, unknown> = {}) => grants.set({ managerId: M1, agentType: "coder", caps: ["shell"], reason: "tests need bun", ...extra });
  return { grants, events, audits, set };
}

async function failure(p: Promise<unknown>): Promise<CliError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof CliError) return err;
    throw err;
  }
  throw new Error("expected a CliError");
}

describe("grants.set", () => {
  test("a manager started with a custom --agent row can't grant that row to itself", async () => {
    const s = setup({ delegation: { caps: ["shell"] }, agents: { [M1]: "lead-x" } });
    const err = await failure(s.set({ agentType: "lead-x" }));
    expect(err.message).toContain("a manager never grants itself");
    expect((await s.set({ agentType: "coder" })).overlays).toHaveLength(1);
    expect((await s.grants.set({ managerId: M2, agentType: "lead-x", caps: ["shell"] })).overlays).toHaveLength(1);
  });

  test("a main-session row (main, manager, an installed main agent) is refused: a manager never grants itself", async () => {
    const m = await loadManifest();
    await saveManifest({ ...m, installs: { user: { mainAgent: "lead" } as never } });
    expect(await mainSessionRows()).toEqual(["main", "manager", "lead"]);
    const s = setup({ delegation: { caps: ["shell"] } });
    for (const row of ["main", "manager", "lead"]) {
      const err = await failure(s.set({ agentType: row }));
      expect([row, err.message]).toEqual([row, `agentType "${row}" is a main-session row; managers grant only worker rows. Ask the owner with request_policy_change`]);
    }
    expect(readOverlays(nodePolicyFs)).toEqual([]);
  });

  test("writes one manager overlay per cap with the default TTL, audits it and emits a grants event", async () => {
    const s = setup();
    const { overlays } = await s.set({ caps: ["shell", "edit"] });
    expect(overlays).toMatchObject([{ row: "coder", cap: "shell", by: `manager:${M1}` }, { row: "coder", cap: "edit" }]);
    expect(Date.parse(overlays[0]!.until) - START.getTime()).toBe(120 * 60_000);
    expect(readOverlays(nodePolicyFs)).toEqual(overlays);
    expect(s.audits.map((a) => [a.decision, a.caps])).toEqual([["grant", ["shell"]], ["grant", ["edit"]]]);
    expect(s.events).toEqual([{ type: "grants", managerId: M1 }]);
  });

  test("a cap outside the delegation scope is rejected and nothing is written", async () => {
    const err = await failure(setup().set({ caps: ["shell", "control"] }));
    expect(err.message).toContain("control is outside the delegated scope");
    expect(readOverlays(nodePolicyFs)).toEqual([]);
  });

  test("the owner may delegate push; a TTL over maxTtlMin is rejected", async () => {
    const s = setup({ delegation: { caps: ["push"], maxTtlMin: 30 } });
    expect((await s.set({ caps: ["push"], ttlMin: 30 })).overlays).toHaveLength(1);
    expect((await failure(s.set({ caps: ["push"], ttlMin: 31 }))).message).toContain("30-minute limit");
  });

  test("409 while the policy is off; 404 for an unknown manager", async () => {
    expect((await failure(setup({ policyOff: true }).set())).message).toBe(POLICY_OFF);
    expect((await failure(setup().set({ managerId: "nobody" }))).reason).toBe("not_found");
  });
});

describe("grants.list and grants.revoke", () => {
  test("a manager lists and revokes only its own; the owner revokes any, and all", async () => {
    const s = setup();
    await s.set();
    await s.grants.set({ managerId: M2, agentType: "writer", caps: ["edit"], reason: "docs" });
    writeOverlays([...readOverlays(nodePolicyFs), { id: "own", row: "coder", cap: "web", until: "2999-01-01T00:00:00.000Z", by: "owner" }], START);
    expect(s.grants.list({ managerId: M1 }).overlays.map((o) => o.cap)).toEqual(["shell"]);
    expect(s.grants.list({}).overlays).toHaveLength(3);
    expect((await failure(s.grants.revoke({ managerId: M1, id: "own" }))).reason).toBe("not_found");
    expect(await s.grants.revoke({ managerId: M1, all: true })).toEqual({ revoked: 1 });
    expect(await s.grants.revoke({ id: "own", by: "owner:loopback" })).toEqual({ revoked: 1 });
    expect(await s.grants.revoke({ all: true, by: "owner" })).toEqual({ revoked: 1 });
    expect(readOverlays(nodePolicyFs)).toEqual([]);
    expect(s.audits.filter((a) => a.decision === "revoke").map((a) => a.by)).toEqual([`manager:${M1}`, "owner:loopback", "owner"]);
  });

  test("forget drops a gone manager's overlays", async () => {
    const s = setup();
    await s.set();
    await s.grants.forget(M1);
    expect(readOverlays(nodePolicyFs)).toEqual([]);
  });
});

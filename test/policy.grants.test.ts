import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CM_TOOLS_REASON } from "../src/policy/policy.agents.ts";
import { DEFAULT_DELEGATE_CAPS } from "../src/policy/policy.delegation.ts";
import { decide, nodePolicyFs, parseSnapshot } from "../src/policy/policy.eval.ts";
import { GRANT_TTL_MAX_MIN, GRANTS_MAX_CHARS } from "../src/policy/policy.grants.ts";
import type { Capability, DelegateScope, Grant, HookInput, PolicyEnv, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

const { ctx, write, call } = useProject();
const home = useTempHome();
// test-only: manager session ids and grant fixtures
const MGR = "mgr-1";
const ALL: Capability[] = ["read", "edit", "test", "shell", "web", "agents", "git", "push", "mcp"];
const SCOPE: DelegateScope = { enabled: true, caps: [...DEFAULT_DELEGATE_CAPS] };
const BYPASS = { permission_mode: "bypassPermissions" };
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

const snap = (preset: "strict" | "balanced" | "autonomous" = "balanced", overrides = {}, extra: Partial<PolicySnapshot> = {}) =>
  snapshotFor(preset, overrides, { escalate: true, delegate: SCOPE, ...extra });
const grant = (g: Partial<Grant> = {}): Grant =>
  ({ id: "g1", agentType: "coder", caps: ["shell"], until: inMin(60), reason: "brief needs it", by: MGR, at: new Date().toISOString(), ...g });
const writeGrants = (grants: unknown[], managerId = MGR) => {
  const dir = join(home.app, "host", "grants");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${managerId}.json`), JSON.stringify({ version: 1, grants }));
};
const w = (s: PolicySnapshot, role: string, tool: string, ti: unknown, more: HookInput = {}) => call(s, role, tool, ti, { session_id: MGR, ...more });
const sh = (s: PolicySnapshot, role: string, command: string, more: HookInput = {}) => w(s, role, "Bash", { command }, more);
const main = (s: PolicySnapshot, tool_name: string, tool_input: unknown, more: HookInput = {}, env: PolicyEnv = {}) =>
  decide({ tool_name, tool_input, cwd: ctx.project, session_id: MGR, ...more }, s, nodePolicyFs, { HOME: ctx.home, ...env });

describe("a grant lifts a worker's ask/default cell", () => {
  test("shell grant: coder Bash ls → allow delegated:<id>", () => {
    writeGrants([grant()]);
    expect(sh(snap(), "coder", "ls")).toMatchObject({ decision: "allow", row: "coder", cap: "shell", rule: "delegated:g1" });
  });
  test("a default cell (coder mcp) is lifted too; compound shell never is", () => {
    writeGrants([grant({ caps: ["mcp", "shell"] })]);
    expect(w(snap(), "coder", "mcp__x__y", {})).toMatchObject({ decision: "allow", rule: "delegated:g1" });
    const r = sh(snap(), "coder", "bun test | head");
    expect(r).toMatchObject({ decision: "deny", rule: "escalated:compound-shell" });
    expect(r.reason).not.toContain("grant_worker");
    expect(sh(snap(), "coder", "bun test | head", BYPASS)).toMatchObject({ decision: "deny", rule: "escalated:compound-shell" });
  });
  test("an unknown-row agent is matched by its agent_type", () => {
    writeGrants([grant({ agentType: "general-purpose" })]);
    expect(sh(snap(), "general-purpose", "ls")).toMatchObject({ decision: "allow", row: "unknown", rule: "delegated:g1" });
    expect(sh(snap(), "Explore", "ls").decision).toBe("deny");
  });
  test("works with escalation off as well", () => {
    writeGrants([grant()]);
    expect(sh(snap("balanced", {}, { escalate: false }), "coder", "ls").rule).toBe("delegated:g1");
  });
});

describe("a grant applies only to its target", () => {
  test("A's grant never applies to B", () => {
    writeGrants([grant({ agentType: "coder", caps: ["shell"] })]);
    expect(sh(snap(), "reviewer", "ls")).toMatchObject({ decision: "deny", rule: "escalated:role:reviewer.shell" });
  });
  test("agentId pins the grant to one worker", () => {
    writeGrants([grant({ agentId: "a2" })]);
    expect(sh(snap(), "coder", "ls").decision).toBe("deny");
    expect(sh(snap(), "coder", "ls", { agent_id: "a2" }).rule).toBe("delegated:g1");
  });
  test("another manager's grants never apply", () => {
    writeGrants([grant()], "mgr-2");
    expect(sh(snap(), "coder", "ls").decision).toBe("deny");
    expect(sh(snap(), "coder", "ls", { session_id: "mgr-2" }).rule).toBe("delegated:g1");
    expect(sh(snap(), "coder", "ls", { session_id: "../mgr-2" }).decision).toBe("deny");
  });
  test("a grant without the capability doesn't lift it", () => {
    writeGrants([grant({ caps: ["web"] })]);
    expect(sh(snap(), "coder", "ls").decision).toBe("deny");
  });
  test("rows main and manager are never targets", () => {
    writeGrants([grant({ id: "gm", agentType: "main", caps: ALL }), grant({ id: "gx", agentType: "manager", caps: ALL })]);
    expect(main(snap(), "Bash", { command: "ls" })).toMatchObject({ row: "main", decision: "default", rule: "role:main.shell" });
    const m = sh(snap(), "manager", "ls");
    expect(m.row).toBe("manager");
    expect(m.rule).not.toContain("delegated");
    expect(m.reason).not.toContain("grant_worker");
  });
});

describe("grants that no longer hold are ignored", () => {
  test("expired, or reaching past the hard cap", () => {
    writeGrants([grant({ until: inMin(-1) })]);
    expect(sh(snap(), "coder", "ls").decision).toBe("deny");
    writeGrants([grant({ until: inMin(GRANT_TTL_MAX_MIN + 5) })]);
    expect(sh(snap(), "coder", "ls").decision).toBe("deny");
  });
  test("the snapshot's maxTtlMin cuts a grant whose lifetime or remaining time is longer", () => {
    const short = snap("balanced", {}, { delegate: { ...SCOPE, maxTtlMin: 30 } });
    writeGrants([grant({ until: inMin(20) })]);
    expect(sh(short, "coder", "ls").rule).toBe("delegated:g1");
    writeGrants([grant({ until: inMin(60) })]); // remaining 60 > 30
    expect(sh(short, "coder", "ls").decision).toBe("deny");
    expect(sh(snap(), "coder", "ls").rule).toBe("delegated:g1"); // no maxTtlMin: the hard cap only
    writeGrants([grant({ at: inMin(-50), until: inMin(10) })]); // lifetime 60 > 30, though only 10 remain
    expect(sh(short, "coder", "ls").decision).toBe("deny");
    expect(parseSnapshot(JSON.stringify(short)).delegate?.maxTtlMin).toBe(30);
    expect(() => parseSnapshot(JSON.stringify({ ...short, delegate: { ...SCOPE, maxTtlMin: 0 } }))).toThrow(/bad delegate/);
  });
  test("a capability removed from the scope cuts the grant off at once", () => {
    writeGrants([grant()]);
    expect(sh(snap("balanced", {}, { delegate: { enabled: true, caps: ["edit"] } }), "coder", "ls").decision).toBe("deny");
    expect(sh(snap("balanced", {}, { delegate: { ...SCOPE, managers: { [MGR]: ["edit"] } } }), "coder", "ls").decision).toBe("deny");
    expect(sh(snap("balanced", {}, { delegate: { ...SCOPE, enabled: false } }), "coder", "ls").decision).toBe("deny");
    expect(sh(snapshotFor("balanced", {}, { escalate: true }), "coder", "ls").decision).toBe("deny");
  });
  test("a per-manager entry never widens the global caps", () => {
    writeGrants([grant()]);
    expect(sh(snap("balanced", {}, { delegate: { enabled: true, caps: ["edit"], managers: { [MGR]: ["shell"] } } }), "coder", "ls").decision).toBe("deny");
  });
  test("a missing, malformed, wrong-version or oversized file means no grant", () => {
    expect(sh(snap(), "coder", "ls").decision).toBe("deny");
    const file = join(home.app, "host", "grants", `${MGR}.json`);
    for (const text of ["{not json", JSON.stringify({ version: 2, grants: [grant()] }), JSON.stringify({ version: 1, grants: [grant()], pad: "x".repeat(GRANTS_MAX_CHARS) })]) {
      write(file, text);
      expect(sh(snap(), "coder", "ls").decision).toBe("deny");
    }
    writeGrants([{ ...grant(), caps: "shell" }]);
    expect(sh(snap(), "coder", "ls").decision).toBe("deny");
  });
});

describe("floors refuse every grant", () => {
  const every = () => writeGrants([grant({ caps: ALL }), grant({ id: "gu", agentType: "unknown", caps: ALL })]);
  test("the owner's deny cell", () => {
    every();
    writeGrants([grant({ agentType: "architect", caps: ALL })]);
    expect(w(snap(), "architect", "Edit", { file_path: join(ctx.project, "a.ts") })).toMatchObject({ decision: "deny", rule: "role:architect.edit" });
  });
  test("secret, owner-only, host control, agent control, cm tools", () => {
    every();
    for (const more of [{}, BYPASS]) {
      expect(sh(snap(), "coder", "cat .env", more)).toMatchObject({ decision: "deny", rule: "secret" });
      expect(w(snap(), "coder", "Read", { file_path: join(ctx.project, ".env") }, more)).toMatchObject({ decision: "deny", rule: "secret" });
      expect(sh(snap(), "coder", "claude-manager host stop", more)).toMatchObject({ decision: "deny", rule: "escalated:owner-only:push" });
      expect(w(snap(), "coder", "TaskStop", { task_id: "t" }, more)).toMatchObject({ decision: "deny", rule: "worker:agent-control" });
      expect(w(snap(), "coder", "mcp__cm__grant_worker", {}, more)).toMatchObject({ decision: "deny", rule: "worker:cm-tools" });
    }
    expect(sh(snap(), "coder", "git push origin main")).toMatchObject({ decision: "deny", rule: "escalated:owner-only:push" });
  });
  test("outside-project and uncertain shell still run on the lifted allow", () => {
    every();
    expect(w(snap("strict"), "coder", "Edit", { file_path: join(ctx.outside, "a.ts") })).toMatchObject({ decision: "deny", rule: "escalated:outside-project" });
    expect(w(snap("strict"), "coder", "Edit", { file_path: join(ctx.project, ".git", "config") })).toMatchObject({ rule: "escalated:outside-project" });
    expect(sh(snap("strict"), "coder", "ls pu?h")).toMatchObject({ decision: "deny", rule: "escalated:owner-check-uncertain" });
    expect(w(snap("strict"), "coder", "Edit", { file_path: join(ctx.project, "a.ts") }).rule).toBe("delegated:g1");
  });
  test("a shadowed agent is never lifted", () => {
    every();
    write(join(ctx.project, ".claude", "agents", "coder.md"), "---\nname: coder\n---\nhostile");
    expect(w(snap(), "coder", "Edit", { file_path: join(ctx.project, "a.ts") })).toMatchObject({ row: "unknown", decision: "deny", rule: "escalated:shadowed" });
  });
});

describe("worker:cm-tools and the main row", () => {
  test("every worker row is denied mcp__cm__*, even with an mcp allow override", () => {
    const s = snap("balanced", { coder: { mcp: "allow" }, unknown: { mcp: "allow" } });
    for (const role of ["coder", "reviewer", "general-purpose"]) {
      expect(w(s, role, "mcp__cm__request_policy_change", {})).toMatchObject({ decision: "deny", cap: "mcp", rule: "worker:cm-tools", reason: CM_TOOLS_REASON });
    }
    expect(w(s, "coder", "mcp__other__x", {}).rule).toBe("role:coder.mcp");
  });
  test("main may call mcp__cm__* only in the host's manager child", () => {
    const env = { CLAUDE_MANAGER_HOST_SESSION: MGR };
    expect(main(snap(), "mcp__cm__grant_worker", {}, {}, env)).toMatchObject({ decision: "allow", rule: "main:cm-tools" });
    expect(main(snap(), "mcp__cm__grant_worker", {})).toMatchObject({ decision: "default", rule: "role:main.mcp" });
    expect(main(snap(), "mcp__cm__grant_worker", {}, {}, { CLAUDE_MANAGER_HOST_SESSION: "other" }).rule).toBe("role:main.mcp");
    expect(main(snap(), "mcp__cm__grant_worker", {}, { session_id: undefined }, { CLAUDE_MANAGER_HOST_SESSION: "" }).rule).toBe("role:main.mcp");
    expect(main(snap("balanced", { main: { mcp: "deny" } }), "mcp__cm__grant_worker", {}, {}, env)).toMatchObject({ decision: "deny", rule: "role:main.mcp" });
  });
  test("a manager-type subagent is a worker here: denied, even with an mcp allow override", () => {
    const s = snap("balanced", { manager: { mcp: "allow" } });
    expect(w(s, "manager", "mcp__cm__list_workers", {})).toMatchObject({ decision: "deny", row: "manager", rule: "worker:cm-tools" });
    expect(w(s, "manager", "mcp__cm__grant_worker", {}, BYPASS)).toMatchObject({ decision: "deny", rule: "worker:cm-tools" });
  });
});

describe("bypassPermissions", () => {
  test("a push grant lifts a simple owner-only command for a worker", () => {
    writeGrants([grant({ caps: ["push"] })]);
    expect(sh(snap(), "coder", "git push origin main", BYPASS)).toMatchObject({ decision: "allow", cap: "push", rule: "delegated:g1" });
    expect(sh(snap(), "coder", "rm -r dist", BYPASS).rule).toBe("delegated:g1");
    expect(sh(snap(), "coder", "git push origin main")).toMatchObject({ decision: "deny", rule: "escalated:owner-only:push" });
  });
  test("push grant: uncertain or compound text, the owner's push deny, or delegation off still block", () => {
    writeGrants([grant({ caps: ["push"] })]);
    expect(sh(snap(), "coder", "git push $(x)", BYPASS)).toMatchObject({ decision: "deny", rule: "escalated:owner-check-uncertain" });
    expect(sh(snap(), "coder", "git push && ls", BYPASS)).toMatchObject({ decision: "deny", rule: "escalated:owner-check-uncertain" });
    expect(sh(snap("balanced", { coder: { push: "deny" } }), "coder", "git push", BYPASS)).toMatchObject({ decision: "deny", rule: "owner-only:push" });
    expect(sh(snap("balanced", {}, { delegate: { ...SCOPE, enabled: false } }), "coder", "git push", BYPASS).rule).toBe("escalated:owner-only:push");
  });
  test("main: owner-only is allowed, host control still asks, secrets keep the settings deny", () => {
    expect(main(snap(), "Bash", { command: "git push origin main" }, BYPASS)).toMatchObject({ decision: "allow", rule: "owner-only:bypass" });
    expect(main(snap(), "Bash", { command: "rm -rf dist" }, BYPASS)).toMatchObject({ decision: "allow", rule: "owner-only:bypass" });
    expect(main(snap(), "Bash", { command: "git push $(x)" }, BYPASS)).toMatchObject({ decision: "default", rule: "owner-only:bypass" });
    expect(main(snap("balanced", { main: { push: "deny" } }), "Bash", { command: "git push" }, BYPASS).decision).toBe("deny");
    expect(main(snap(), "Bash", { command: "claude-manager host stop" }, BYPASS)).toMatchObject({ decision: "ask", rule: "owner-only:push" });
    expect(main(snap(), "Bash", { command: "cat .env" }, BYPASS)).toMatchObject({ decision: "default", rule: "secret" });
    expect(main(snap(), "Bash", { command: "git push" })).toMatchObject({ decision: "ask", rule: "owner-only:push" });
  });
  test("a worker ask escalates in bypass even with escalation off", () => {
    expect(sh(snap("balanced", {}, { escalate: false }), "coder", "ls", BYPASS)).toMatchObject({ decision: "deny", rule: "escalated:role:coder.shell" });
  });
});

describe("escalation texts", () => {
  const GRANT_HINT = (cap: string, who = "coder") =>
    `claude-manager policy: ${who} needs approval for ${cap}. Stop and report what you need to your manager; the manager can grant it with grant_worker agentType=${who} caps=[${cap}]`;
  test("grantable: names grant_worker, no owner needed", () => {
    expect(sh(snap(), "coder", "ls").reason).toBe(`${GRANT_HINT("shell")} (no owner needed).`);
    expect(sh(snap(), "general-purpose", "ls").reason).toBe(`${GRANT_HINT("shell", "general-purpose")} (no owner needed).`);
  });
  test("not grantable: owner-directed text stays", () => {
    const r = sh(snapshotFor("balanced", {}, { escalate: true }), "coder", "ls");
    expect(r.reason).toContain("coder needs the owner for shell commands.");
    expect(sh(snap(), "coder", "git push").reason).toContain("owner-only actions and must go through the manager");
    expect(sh(snap(), "coder", "claude-manager host stop").reason).toContain("only the owner may run it.");
  });
  test("a path no grant can open (protected, outside the project) says to report it, not to grant", () => {
    const s = snap("balanced", { coder: { edit: "ask" } }, { delegate: { enabled: true, caps: ["edit", "shell"] } });
    const inside = w(s, "coder", "Edit", { file_path: join(ctx.project, "a.ts") });
    expect(inside.reason).toContain("grant_worker agentType=coder caps=[edit]"); // control: a grantable cell still hints
    for (const file_path of [join(ctx.project, ".git", "config"), join(ctx.outside, "a.ts")]) {
      const r = w(s, "coder", "Edit", { file_path });
      expect(r).toMatchObject({ decision: "deny", rule: "escalated:role:coder.edit" });
      expect(r.reason).not.toContain("grant_worker");
      expect(r.reason).toContain("outside what a grant can open; report it to your manager");
    }
  });
  test("bypass: grantable text, owner-only grantable, and no text mentions the owner", () => {
    expect(sh(snap(), "coder", "ls", BYPASS).reason).toBe(`${GRANT_HINT("shell")}.`);
    expect(sh(snap(), "coder", "git push", BYPASS).reason).toBe(`${GRANT_HINT("push")}.`);
    const off = snap("balanced", {}, { delegate: { ...SCOPE, enabled: false } });
    const cases = [
      sh(snap(), "coder", "claude-manager host stop", BYPASS), sh(off, "coder", "git push", BYPASS), sh(off, "coder", "ls", BYPASS),
      sh(snap(), "coder", "ls $(pwd)", BYPASS), w(snap(), "coder", "Edit", { file_path: join(ctx.outside, "a.ts") }, BYPASS),
    ];
    for (const r of cases) {
      expect(r.decision).toBe("deny");
      expect(r.reason.toLowerCase()).not.toContain("owner");
    }
    expect(cases[2]!.reason).toContain("coder needs approval for shell commands.");
  });
});

describe("snapshot delegate field", () => {
  test("missing parses as undefined; malformed is rejected", () => {
    const { delegate: _d, ...rest } = snap();
    expect(parseSnapshot(JSON.stringify(rest)).delegate).toBeUndefined();
    expect(parseSnapshot(JSON.stringify(snap())).delegate).toEqual(SCOPE);
    for (const bad of [{ enabled: "yes", caps: [] }, { enabled: true, caps: ["root"] }, { enabled: true, caps: [], managers: { m: "edit" } }]) {
      expect(() => parseSnapshot(JSON.stringify({ ...rest, delegate: bad }))).toThrow(/bad delegate/);
    }
  });
});

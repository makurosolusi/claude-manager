import { beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { overlaysPath } from "../src/policy/policy.overlays.ts";
import type { HookInput, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";

// Release review r78: who an overlay lifts, and a worker's `default` (outside the project, or in bypass).
const { ctx, write, call } = useProject();
const SID = "s-1";
const BYPASS = { permission_mode: "bypassPermissions" };
const later = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const snap = (extra: Partial<PolicySnapshot> = {}) =>
  snapshotFor("autonomous", {}, { workersAskManager: true, delegate: { caps: ["shell", "edit"], maxTtlMin: 120 }, ...extra });
const overlay = (row: string, cap: string, by: string) =>
  write(overlaysPath(), JSON.stringify({ version: 1, overlays: [{ id: "o1", row, cap, until: later(30), by }] }));
const mainAs = (s: PolicySnapshot, agent_type: string | undefined, tool_name: string, tool_input: unknown, more: HookInput = {}) =>
  decide({ agent_type, tool_name, tool_input, cwd: ctx.project, session_id: SID, ...more }, s, nodePolicyFs, { HOME: ctx.home });
const coderWrite = (file_path: string, more: HookInput = {}) => call(snap(), "coder", "Write", { file_path }, { session_id: SID, ...more });
beforeEach(() => rmSync(overlaysPath(), { force: true }));

describe("overlays: who they lift", () => {
  test("a manager grant on the manager row never lifts the main/manager session", () => {
    overlay("manager", "shell", `manager:${SID}`);
    const s = snapshotFor("strict", {}, { workersAskManager: true, delegate: { caps: ["shell"], maxTtlMin: 120 } });
    expect(mainAs(s, "manager", "Bash", { command: "ls" })).toMatchObject({ decision: "ask", rule: "role:manager.shell" });
    overlay("main", "shell", `manager:${SID}`);
    expect(mainAs({ ...s, mainUsesAgentRow: false }, "manager", "Bash", { command: "ls" }).rule).toBe("role:main.shell");
  });
  test("the owner's 24 h Allow on a worker's row lifts that worker, not other rows", () => {
    overlay("reviewer", "push", "owner");
    expect(call(snap(), "reviewer", "Bash", { command: "git push" }, { session_id: SID })).toMatchObject({ decision: "allow", rule: "overlay:o1" });
    expect(call(snap(), "coder", "Bash", { command: "git push" }, { session_id: SID }).rule).toBe("to-manager:role:coder.push");
  });
});

describe("a worker's default → its manager", () => {
  test("bypass: ~/.zshrc, .git/hooks and .claude/agents are a to-manager deny", () => {
    for (const p of [join(ctx.home, ".zshrc"), join(ctx.project, ".git/hooks/pre-commit"), join(ctx.project, ".claude/agents/x.md")]) {
      const r = coderWrite(p, BYPASS);
      expect([p, r.decision, r.rule]).toEqual([p, "deny", "to-manager:outside-project"]);
      expect(r.reason).toContain("outside the project; report to your manager");
    }
  });
  test("bypass: a default MCP cell goes to the manager; an in-project read still runs", () => {
    expect(call(snap(), "coder", "mcp__github__create_pr", {}, BYPASS)).toMatchObject({ decision: "deny", rule: "to-manager:role:coder.mcp" });
    expect(call(snap(), "unknown-x", "Read", { file_path: join(ctx.project, "a.ts") }, BYPASS).decision).toBe("default");
    expect(call(snap(), "unknown-x", "Read", { file_path: join(ctx.home, ".zshrc") }, BYPASS).rule).toBe("to-manager:outside-project");
  });
  test("outside bypass: outside the project goes to the manager with workersAskManager on, stays default with it off", () => {
    expect(coderWrite(join(ctx.home, ".zshrc")).rule).toBe("to-manager:outside-project");
    expect(call(snap({ workersAskManager: false }), "coder", "Write", { file_path: join(ctx.home, ".zshrc") }).decision).toBe("default");
  });
  test("main is unchanged: outside the project stays default, in bypass too", () => {
    for (const more of [{}, BYPASS]) {
      expect(mainAs(snap(), undefined, "Write", { file_path: join(ctx.home, ".zshrc") }, more).decision).toBe("default");
    }
  });
});

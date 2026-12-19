import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { BRIEF_SCOPE_REASON, BRIEF_SCOPE_RULE } from "../src/policy/policy.agents.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";

// The owner's rule: tests cover only the changed feature or the bug. The Agent/Task launch of a tester, or of any brief that
// asks for QC, E2E or visual testing, is refused until the brief names its `Scope:`.

const launch = (subagent_type: string, prompt: string, tool_name = "Agent", protect: "off" | "ask" | "manager" = "off") => {
  const input: HookInput = { tool_name, tool_input: { subagent_type, prompt, description: "d" }, session_id: "s-1", cwd: "/p" };
  return decide(input, snapshotFor(protect), nodePolicyFs, { CLAUDE_PROJECT_DIR: "/p" });
};

describe("testing briefs name their scope", () => {
  test("a tester brief without a Scope line is denied with the owner's message, at every protection level and for Task", () => {
    for (const protect of ["off", "ask", "manager"] as const) {
      for (const tool of ["Agent", "Task"]) {
        const r = launch("tester", "Run the app and check everything works.", tool, protect);
        expect([protect, tool, r.decision, r.rule, r.reason]).toEqual([protect, tool, "deny", BRIEF_SCOPE_RULE, BRIEF_SCOPE_REASON]);
      }
    }
    expect(launch("plugin:tester", "Check it.").rule).toBe(BRIEF_SCOPE_RULE);
    expect(BRIEF_SCOPE_REASON).toContain("Add `Scope: <features/pages under test>`; tests cover only the changed feature or the bug.");
  });

  test("any role's brief whose first line or Task: line asks for QC or E2E needs Scope too", () => {
    for (const prompt of ["Do a QC pass on the dashboard.", "Run the E2E suite.\nmore", "task: T-9\nTask: E2E the signup flow", "\n  QC round 2"]) {
      expect([prompt, launch("coder", prompt).rule]).toEqual([prompt, BRIEF_SCOPE_RULE]);
    }
  });

  test("prose that only mentions testing words is not a testing brief", () => {
    const prose = [
      "Fix the login bug.\nConstraints: no E2E, unit tests only.", "Add end-to-end encryption to the vault export.",
      "Polish the header.\nThe reviewer does a visual review after.", "Run the e2e suite.", "Fix the QCOM driver path.",
    ];
    for (const prompt of prose) expect([prompt, launch("coder", prompt).rule]).not.toEqual([prompt, BRIEF_SCOPE_RULE]);
  });

  test("a Scope line lets it through; other briefs are not touched", () => {
    const scoped = [
      "Check the export.\nScope: export page, test/export.test.ts", "QC the fix.\n- Scope: the login bug", "E2E.\n**Scope:** settings page",
      "Visual check.\n  scope: header on phone", "Check it.\nScope:\n- login page\n- test/login.test.ts", "QC.\n**Scope:**\n  * settings page",
    ];
    for (const prompt of scoped) expect([prompt, launch("tester", prompt).rule]).not.toEqual([prompt, BRIEF_SCOPE_RULE]);
    for (const prompt of ["Fix the bug in src/a.ts and run its test.", "Review the diff for quality."]) {
      expect([prompt, launch("coder", prompt).rule]).not.toEqual([prompt, BRIEF_SCOPE_RULE]);
    }
    expect(launch("contester", "Check it.").rule).not.toBe(BRIEF_SCOPE_RULE);
  });

  test("an empty Scope, one followed by prose instead of bullets, or one only in a heading does not count", () => {
    for (const prompt of ["Check it.\nScope:", "Check it.\nScope:   \n", "## Scope\nthe export page", "Check it.\nScope:\nsee below", "Check it.\nScope:\n\n- far away"]) {
      expect([prompt, launch("tester", prompt).rule]).toEqual([prompt, BRIEF_SCOPE_RULE]);
    }
  });
});

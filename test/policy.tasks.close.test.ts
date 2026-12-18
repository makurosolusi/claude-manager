import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { changesProtection } from "../src/policy/policy.three.ts";
import { shellCalls } from "../src/policy/policy.shell.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// `tasks close` and the tasks_close tool are a manager's audited call: a worker (subagent) is refused, the manager is not.
useTempHome();
const { bash } = useProject();
const SID = "s-1";
const CLOSE = 'claude-manager tasks close T-12 --as cancelled --reason "stale"';
const changes = (command: string, worker: boolean) => shellCalls(command, "sh").some((c) => changesProtection(c, worker, undefined));

describe("tasks close", () => {
  test("changes the protection for a worker only", () => {
    expect(changes(CLOSE, true)).toBe(true);
    expect(changes(CLOSE, false)).toBe(false);
    expect(changes("claude-manager tasks close --help", true)).toBe(false);
  });

  test("a worker's shell call is not allowed; under manager protection it is not run as asked", () => {
    for (const protect of ["ask", "manager"] as const) expect(bash(snapshotFor(protect), "coder", CLOSE).decision).not.toBe("allow");
    expect(bash(snapshotFor("ask"), "coder", CLOSE).decision).toBe("ask");
  });

  test("the tasks_close tool never prompts in the host's manager and asks for a worker", () => {
    const input = { tool_name: "mcp__cm__tasks_close", tool_input: {}, session_id: SID };
    expect(decide(input, snapshotFor("ask"), nodePolicyFs, { CLAUDE_MANAGER_HOST_SESSION: SID }).decision).toBe("allow");
    expect(decide({ ...input, agent_id: "a" }, snapshotFor("ask"), nodePolicyFs, { CLAUDE_MANAGER_HOST_SESSION: SID }).decision).toBe("ask");
  });
});

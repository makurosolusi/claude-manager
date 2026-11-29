import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";

const { ctx, call } = useProject();
const STOPS = ["TaskStop", "SendMessage"];

describe("agent control is the agents cell (no worker floor, no unsafe-stop guard)", () => {
  test("workers stop and message agents as their agents cell says", () => {
    for (const tool of STOPS) {
      expect(call(snapshotFor("balanced"), "manager", tool, { task_id: "t1" })).toMatchObject({ decision: "allow", cap: "agents" });
      expect(call(snapshotFor("strict"), "coder", tool, { task_id: "t1" })).toMatchObject({ decision: "ask", cap: "agents" });
      expect(call(snapshotFor("balanced"), "coder", tool, { task_id: "t1" })).toMatchObject({ decision: "default", cap: "agents" });
      expect(call(snapshotFor("balanced", { coder: { agents: "allow" } }), "coder", tool, {}).decision).toBe("allow");
    }
  });
  test("main follows its own cell, an owner deny included", () => {
    const main = (snap: ReturnType<typeof snapshotFor>, tool: string) =>
      decide({ tool_name: tool, tool_input: { task_id: "t1" }, cwd: ctx.project }, snap, nodePolicyFs, { HOME: ctx.home });
    for (const tool of [...STOPS, "Agent"]) {
      expect(main(snapshotFor("autonomous"), tool)).toMatchObject({ row: "main", decision: "default", cap: "agents" });
      expect(main(snapshotFor("balanced", { main: { agents: "deny" } }), tool).decision).toBe("deny");
    }
  });
});

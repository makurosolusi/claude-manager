import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_CONTROL_REASON } from "../src/policy/policy.agents.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { sleepMainRow } from "../src/policy/policy.sleep.ts";
import type { PolicySnapshot, PresetName } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

const { ctx, call } = useProject();
const home = useTempHome();
const PRESETS: PresetName[] = ["strict", "balanced", "autonomous"];
const TOOLS: [string, unknown][] = [["TaskStop", { task_id: "t1" }], ["SendMessage", { to: "x", message: "hi" }]];
const SESSION = "sess-1";
// test-only: local wall times
const NOW = new Date(2026, 10, 28, 23, 0);
const UNTIL = new Date(2026, 10, 29, 7, 30).toISOString();

const main = (snap: PolicySnapshot, tool_name: string, tool_input: unknown) =>
  decide({ tool_name, tool_input, cwd: ctx.project, session_id: SESSION }, snap, nodePolicyFs, { HOME: ctx.home });
const sleeping = (preset: "strict" | "balanced", overrides = {}) =>
  snapshotFor(preset, overrides, {
    sleep: { since: NOW.toISOString(), until: UNTIL, projectDir: ctx.project, maxContinues: 10, mainRow: sleepMainRow(preset, snapshotFor(preset, overrides).matrix.main!) },
  });
const writeUnsafe = (unsafe: unknown[]) => {
  mkdirSync(join(home.app, "host", "workers"), { recursive: true });
  writeFileSync(join(home.app, "host", "workers", `${SESSION}.json`), JSON.stringify({ unsafe }));
};

describe("worker:agent-control floor", () => {
  for (const preset of PRESETS) {
    for (const [tool, input] of TOOLS) {
      for (const role of ["coder", "reviewer", "general-purpose"]) {
        test(`${preset}: ${role} ${tool} is denied, even with escalate on and an owner override`, () => {
          for (const snap of [snapshotFor(preset), snapshotFor(preset, { coder: { agents: "allow" }, unknown: { agents: "allow" } }, { escalate: true })]) {
            expect(call(snap, role, tool, input)).toMatchObject({
              decision: "deny", cap: "agents", rule: "worker:agent-control", reason: AGENT_CONTROL_REASON,
            });
          }
        });
      }
    }
  }
  test("the reason text is exact", () => {
    expect(AGENT_CONTROL_REASON).toBe(
      "claude-manager policy: workers never stop, pause or message other agents or the manager; only the manager and the owner do. " +
        "Finish your task, or end it with a report saying what should be stopped and why.",
    );
  });
  test("asleep: a worker is still denied with the same rule", () => {
    for (const preset of ["strict", "balanced"] as const) {
      const snap = sleeping(preset, { coder: { agents: "allow" } });
      const r = decide({ agent_id: "a1", agent_type: "coder", tool_name: "TaskStop", tool_input: { task_id: "t" }, cwd: ctx.project }, snap, nodePolicyFs, { HOME: ctx.home }, NOW);
      expect(r).toMatchObject({ decision: "deny", rule: "worker:agent-control", reason: AGENT_CONTROL_REASON });
    }
  });
  test("a worker's Agent call is not covered by the floor", () => {
    expect(call(snapshotFor("balanced"), "coder", "Agent", { prompt: "x" }).rule).toBe("role:coder.agents");
  });
  test("the manager row is allowed", () => {
    for (const preset of PRESETS) {
      for (const [tool, input] of TOOLS) {
        expect(call(snapshotFor(preset), "manager", tool, input)).toMatchObject({ decision: "allow", rule: "role:manager.agents" });
      }
    }
  });
});

describe("main row", () => {
  test("TaskStop, SendMessage and Agent are never ask or deny under any preset", () => {
    for (const preset of PRESETS) {
      for (const [tool, input] of [...TOOLS, ["Agent", { prompt: "x" }] as [string, unknown]]) {
        expect(["ask", "deny"]).not.toContain(main(snapshotFor(preset), tool, input).decision);
      }
    }
  });
  test("an owner override main.agents = deny is respected", () => {
    for (const [tool, input] of TOOLS) {
      expect(main(snapshotFor("balanced", { main: { agents: "deny" } }), tool, input)).toMatchObject({ decision: "deny", rule: "role:main.agents" });
    }
  });
});

describe("worker:unsafe-stop guard", () => {
  test("denies a target listed as unsafe, for task_id, shell_id and id", () => {
    writeUnsafe(["w1"]);
    for (const key of ["task_id", "shell_id", "id"]) {
      expect(main(snapshotFor("balanced"), "TaskStop", { [key]: "w1" })).toMatchObject({
        decision: "deny", row: "main", rule: "worker:unsafe-stop",
        reason: "worker w1 is running a git or owner-only command; wait until list_workers shows it idle, then stop it.",
      });
    }
  });
  test("allows a target that is not unsafe, and a call without a target", () => {
    writeUnsafe(["w1"]);
    expect(main(snapshotFor("balanced"), "TaskStop", { task_id: "w2" })).toMatchObject({ decision: "default", rule: "role:main.agents" });
    expect(main(snapshotFor("balanced"), "TaskStop", {}).decision).toBe("default");
  });
  test("a missing, oversized or malformed file means no guard", () => {
    expect(main(snapshotFor("balanced"), "TaskStop", { task_id: "w1" }).decision).toBe("default");
    const dir = join(home.app, "host", "workers");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${SESSION}.json`), "{not json");
    expect(main(snapshotFor("balanced"), "TaskStop", { task_id: "w1" }).decision).toBe("default");
    writeFileSync(join(dir, `${SESSION}.json`), JSON.stringify({ unsafe: ["w1"], pad: "x".repeat(70_000) }));
    expect(main(snapshotFor("balanced"), "TaskStop", { task_id: "w1" }).decision).toBe("default");
  });
  test("does not apply to SendMessage", () => {
    writeUnsafe(["w1"]);
    expect(main(snapshotFor("balanced"), "SendMessage", { to: "w1" }).decision).toBe("default");
  });
  test("legacy stop tools are guarded like TaskStop", () => {
    writeUnsafe(["w1"]);
    for (const tool of ["KillShell", "KillBash"]) {
      expect(main(snapshotFor("balanced"), tool, { shell_id: "w1" })).toMatchObject({ decision: "deny", rule: "worker:unsafe-stop" });
    }
  });
  test("a subagent of type manager is guarded too", () => {
    writeUnsafe(["w1"]);
    const asManager = (task_id: string) =>
      decide({ agent_id: "m1", agent_type: "manager", session_id: SESSION, tool_name: "TaskStop", tool_input: { task_id }, cwd: ctx.project },
        snapshotFor("balanced"), nodePolicyFs, { HOME: ctx.home });
    expect(asManager("w1")).toMatchObject({ decision: "deny", row: "manager", rule: "worker:unsafe-stop" });
    expect(asManager("w2")).toMatchObject({ decision: "allow", rule: "role:manager.agents" });
  });
  test("matches any of a worker's ids (flat, nested list or object entries)", () => {
    for (const unsafe of [["task-1", "agent-1", "toolu_1"], [["task-1", "agent-1", "toolu_1"]], [{ taskId: "task-1", agentId: "agent-1", toolUseId: "toolu_1" }]]) {
      writeUnsafe(unsafe);
      for (const id of ["task-1", "agent-1", "toolu_1"]) {
        expect(main(snapshotFor("balanced"), "TaskStop", { task_id: id }).rule).toBe("worker:unsafe-stop");
      }
      expect(main(snapshotFor("balanced"), "TaskStop", { task_id: "other" }).rule).not.toBe("worker:unsafe-stop");
    }
  });
});

describe("legacy agent-control names", () => {
  test("a worker may not call KillShell, KillBash or TeamDelete", () => {
    for (const tool of ["KillShell", "KillBash", "TeamDelete"]) {
      expect(call(snapshotFor("autonomous"), "coder", tool, { shell_id: "x" })).toMatchObject({ decision: "deny", rule: "worker:agent-control" });
    }
  });
});

describe("escalation text", () => {
  test("agents need reads 'spawning agents'", () => {
    const r = call(snapshotFor("balanced", {}, { escalate: true }), "coder", "Agent", { prompt: "x" });
    expect(r.reason).toContain("coder needs the owner for spawning agents.");
  });
});

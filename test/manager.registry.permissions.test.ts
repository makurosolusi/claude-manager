import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { STOPPED_MESSAGE } from "../src/host/manager.registry.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { MIN, one, projectIn, regs, setup, T0 } from "./manager.registry.fixture.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();
const project = (name = "proj") => projectIn(home.home, name);

describe("permissions", () => {
  test("allow reaches the child", async () => {
    const s = setup({ fixture: "permission-allow" });
    const m = await s.reg.start({ cwd: project(), prompt: "run git status" });
    const a = await s.approval();
    expect(one(s.reg, m.id).status).toBe("needs_you");
    expect(s.reg.status(m.id).approvals.map((x) => x.id)).toEqual([a.id]);
    s.approvals.answer(a.id, "loopback", "allow");
    await s.turnEnd(); // the fake exits 2 instead when the answer isn't allow
    expect(s.events.some((e) => e.type === "resolved" && e.approvalId === a.id && e.decision === "allow")).toBe(true);
    expect(one(s.reg, m.id).status).toBe("waiting");
  });

  test("deny reaches the child", async () => {
    const s = setup({ fixture: "permission-deny" });
    await s.reg.start({ cwd: project(), prompt: "run git status" });
    s.approvals.answer((await s.approval()).id, "loopback", "deny", { message: "no" });
    await s.turnEnd();
  });

  test("away denies at once without asking the owner", async () => {
    const cwd = project();
    const until = new Date(T0 + 8 * 60 * MIN).toISOString();
    const snapshot = { version: 1, matrix: {}, testCommands: [], ownerOnly: [], owned: {}, escalate: false,
      sleep: { since: new Date(T0).toISOString(), until, projectDir: cwd, maxContinues: 5, mainRow: {} as never } } as PolicySnapshot;
    const s = setup({ fixture: "permission-deny", snapshot });
    await s.reg.start({ cwd, prompt: "run git status" });
    await s.turnEnd();
    expect(s.events.some((e) => e.type === "approval")).toBe(false);
    expect(s.events.find((e) => e.type === "resolved")).toMatchObject({ decision: "away", by: "away" });
  });

  test("a chat-mode worker's prompt is evaluated against its own row (its agent type), not `unknown`", async () => {
    const fixture = join(home.home, "worker-prompt.jsonl");
    const cwd = project();
    writeFileSync(fixture, [
      { __cue: "wait_user" },
      { type: "assistant", parent_tool_use_id: null, message: { id: "msg_a", content: [{ type: "tool_use", id: "toolu_a", name: "Agent", input: { subagent_type: "coder", run_in_background: true, description: "d", prompt: "p" } }] } },
      { type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "async_launched agentId: ag1", is_error: false }] } },
      { type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "curl example.test" }, agent_id: "ag1", tool_use_id: "toolu_b" } },
      { __cue: "wait_control_response", request_id: "p1", expect: "deny" },
      { type: "result", subtype: "success", is_error: false, user_message_uuid: "{{USER_UUID}}" },
    ].map((l) => JSON.stringify(l)).join("\n"));
    const base = snapshotFor("balanced");
    // Only the `coder` row asks on shell; the `unknown` row's default would go to the owner instead of a host deny.
    const snapshot: PolicySnapshot = {
      ...base, escalate: false, delegate: { enabled: true, caps: ["shell"] }, matrix: { ...base.matrix, coder: { ...base.matrix.unknown!, shell: "ask" } },
    };
    const s = setup({ fixture, snapshot });
    await s.reg.start({ cwd, prompt: "go" });
    await s.turnEnd(); // the fake exits 2 unless the host denied
    expect(s.events.some((e) => e.type === "approval")).toBe(false);
    expect(s.events.find((e) => e.type === "resolved")).toMatchObject({ decision: "deny", by: "host" });
  });

  test("approvals still pending when the child exits are denied", async () => {
    const s = setup({ fixture: "permission-allow" });
    const m = await s.reg.start({ cwd: project(), prompt: "run git status" });
    const a = await s.approval();
    await s.reg.stop(m.id);
    expect(s.approvals.get(a.id)).toMatchObject({ status: "denied", message: STOPPED_MESSAGE });
    expect(one(s.reg, m.id).status).toBe("suspended");
  });
});

describe("reap", () => {
  test("only after the idle window, and only when quiet", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "hi" });
    await s.turnEnd();
    expect(await s.reg.reapTick(new Date(s.clock.t + 5 * MIN))).toEqual([]);
    expect(await s.reg.reapTick(new Date(s.clock.t + 31 * MIN))).toEqual([m.id]);
    expect(one(s.reg, m.id)).toMatchObject({ status: "suspended", exit: { reason: "reaped" } });
  });

  test("never with an Agent call still open", async () => {
    const fixture = join(home.home, "agent.jsonl");
    writeFileSync(fixture, [
      { __cue: "wait_user" },
      { type: "command_lifecycle", command_uuid: "{{USER_UUID}}", state: "started" },
      { type: "assistant", parent_tool_use_id: null, message: { id: "msg_a", content: [{ type: "tool_use", id: "toolu_a", name: "Agent", input: {} }] } },
      { type: "result", subtype: "success", is_error: false, user_message_uuid: "{{USER_UUID}}" },
    ].map((l) => JSON.stringify(l)).join("\n"));
    const s = setup({ fixture });
    await s.reg.start({ cwd: project(), prompt: "delegate" });
    await s.turnEnd();
    expect(await s.reg.reapTick(new Date(s.clock.t + 120 * MIN))).toEqual([]);
  });
});

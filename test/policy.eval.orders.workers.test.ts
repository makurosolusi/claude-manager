import { describe, expect, test } from "bun:test";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { revokeOrder, writeOrder } from "../src/policy/policy.orders.ts";
import type { HookInput, PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// v2.1.1: an owner order also covers the workers sent in that session (same session_id), for the rest of that session (no timer).
const home = useTempHome();
const SID = "11111111-2222-4333-8444-555555555555", OTHER = "99999999-2222-4333-8444-555555555555"; // test-only session ids
const snap = (overrides = {}): PolicySnapshot =>
  snapshotFor("autonomous", overrides, { workersAskManager: true, delegate: { caps: ["shell", "edit"], maxTtlMin: 120 } });
const PUSH = { tool: "Bash", input: { command: "git push origin main" } };
// A Monitor on the dashboard API touches control only.
const CONTROL = () => ({ tool: "Monitor", input: { ws: { url: "ws://localhost:5757/api/ws" } } });
const worker = (call: { tool: string; input: unknown }, more: HookInput = {}, s = snap(), env = {}, now = new Date()) =>
  decide({ agent_id: "a1", agent_type: "coder", tool_name: call.tool, tool_input: call.input, cwd: home.home, session_id: SID, ...more },
    s, nodePolicyFs, { HOME: home.home, ...env }, now);
const order = (caps: ("push" | "control")[], sid = SID, now = Date.now()) => writeOrder(sid, caps, { source: "host", now });

describe("an owner order covers its session's workers", () => {
  test("without an order the worker's push and control go to its manager", () => {
    expect(worker(PUSH).rule).toBe("to-manager:role:coder.push");
    expect(worker(CONTROL()).rule).toBe("to-manager:role:coder.control");
  });
  test("an active control order allows the worker's control Ask, logged as order-worker:control", () => {
    order(["control"]);
    expect(worker(CONTROL())).toMatchObject({ decision: "allow", cap: "control", rule: "order-worker:control" });
  });
  test("an active push order allows the worker's push", () => {
    order(["push"]);
    expect(worker(PUSH)).toMatchObject({ decision: "allow", rule: "order-worker:push" });
  });
  test("a cap the order doesn't name still goes to the manager", () => {
    order(["push"]);
    expect(worker(CONTROL()).rule).toBe("to-manager:role:coder.control");
  });
  test("an order typed in another session doesn't reach this worker", () => {
    order(["push", "control"], OTHER);
    expect(worker(PUSH).rule).toBe("to-manager:role:coder.push");
  });
  test("an order still lifts the worker 10 h later; revoking it ends that", () => {
    order(["push"], SID, Date.now() - 10 * 3600_000);
    expect(worker(PUSH)).toMatchObject({ decision: "allow", rule: "order-worker:push" });
    revokeOrder(SID, ["push"]);
    expect(worker(PUSH).rule).toBe("to-manager:role:coder.push");
  });
  test("an owner Block still denies", () => {
    order(["push"]);
    expect(worker(PUSH, {}, snap({ coder: { push: "deny" } }))).toMatchObject({ decision: "deny", rule: "role:coder.push" });
  });
  test("bypass without an order doesn't lift a worker", () => {
    expect(worker(PUSH, { permission_mode: "bypassPermissions" }).rule).toBe("to-manager:role:coder.push");
  });
  test("a host manager's child worker: the host order (keyed by the host session id) covers it", () => {
    const env = { CLAUDE_MANAGER_HOST_SESSION: SID };
    order(["control"]);
    expect(worker(CONTROL(), {}, snap(), env).rule).toBe("order-worker:control");
    expect(worker(CONTROL(), { session_id: OTHER }, snap(), env).rule).toBe("to-manager:role:coder.control");
  });
  test("the main session keeps its own rule", () => {
    order(["push"]);
    expect(decide({ tool_name: "Bash", tool_input: PUSH.input, cwd: home.home, session_id: SID }, snap(), nodePolicyFs, { HOME: home.home }).rule).toBe("owner-order");
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { workerBusyMaxMs } from "../src/host/manager.lifecycle.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { agentCall, reg, result, T0 as REG_T0 } from "./workers.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Nested workers: a worker's own Agent calls (manager -> debugger, coder) are tracked under their parent, and a running
// grandchild keeps the chat up (owner, 2026-12-06: "Paused to free up room" while debugger and coder still ran).

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const T0 = Date.parse("2026-12-06T09:39:00Z"); // test-only
const MIN = 60_000;
const nestedCall = (parent: string, id: string, input: Record<string, unknown>): UiEvent =>
  ({ type: "worker", parentToolUseId: parent, kind: "assistant", toolUses: [{ id, name: "Agent", input }] });

describe("WorkerRegistry nested workers", () => {
  test("a worker's Agent calls list under it, keep the manager busy after the parent returns, and end on their own", () => {
    const { r } = reg();
    r.onEvent(agentCall("toolu_m", { subagent_type: "manager", description: "Web client", name: "wkr-manager-web-client-01", prompt: "lead" }));
    r.onEvent(nestedCall("toolu_m", "toolu_d", { subagent_type: "debugger", description: "Stress-test e2e", run_in_background: true, prompt: "p" }));
    r.onEvent(nestedCall("toolu_m", "toolu_c", { subagent_type: "coder", description: "Track D", prompt: "p" }));
    r.onEvent({ type: "worker", parentToolUseId: "toolu_d", kind: "assistant", agentId: "agentD", toolUses: [{ id: "b1", name: "Bash", input: { command: "bun test" } }] });
    r.onEvent(result("toolu_m", "Launched debugger and coder.\nagentId: agentM"));
    expect(r.find("agentM")).toMatchObject({ status: "completed", name: "wkr-manager-web-client-01" });
    expect(r.find("toolu_d")).toMatchObject({ status: "running", type: "debugger", parentToolUseId: "toolu_m", agentId: "agentD", lastTool: "Bash" });
    expect(r.find("toolu_c")).toMatchObject({ status: "running", parentToolUseId: "toolu_m" });
    expect(r.busy(REG_T0, MIN)).toBe(true);
    // A foreground nested call ends on its tool_result inside the parent's lines; a background one on its task event.
    r.onEvent({ type: "worker", parentToolUseId: "toolu_m", kind: "user", toolResults: ["toolu_c"] });
    expect(r.find("toolu_c")?.status).toBe("completed");
    expect(r.find("toolu_d")?.status).toBe("running");
    r.onEvent({ type: "task", phase: "notification", taskId: "task-d", toolUseId: "toolu_d", status: "completed" });
    expect(r.find("toolu_d")?.status).toBe("completed");
    expect(r.busy(REG_T0, MIN)).toBe(false);
  });

  test("the manager's own calls carry no parent", () => {
    const { r } = reg();
    r.onEvent(agentCall("toolu_x", { subagent_type: "coder", prompt: "p" }));
    expect(r.find("toolu_x")?.parentToolUseId).toBeUndefined();
  });
});

const regs: ManagerRegistry[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((x) => x.stopAll()));
});
const home = useTempHome();

/** A turn whose foreground manager worker launches a background coder, returns, and the turn ends while the coder runs. */
function fixture(): string {
  const path = join(home.home, `fixture-${crypto.randomUUID()}.jsonl`);
  writeFileSync(path, [
    { __cue: "wait_user" },
    { type: "command_lifecycle", command_uuid: "{{USER_UUID}}", state: "started" },
    { type: "assistant", parent_tool_use_id: null, message: { id: "msg_a", content: [{ type: "tool_use", id: "toolu_m", name: "Agent", input: { subagent_type: "manager", prompt: "lead" } }] } },
    { type: "assistant", parent_tool_use_id: "toolu_m", agent_id: "aM", message: { content: [{ type: "tool_use", id: "toolu_c", name: "Agent", input: { subagent_type: "coder", prompt: "p", run_in_background: true } }] } },
    { type: "user", parent_tool_use_id: "toolu_m", agent_id: "aM", message: { content: [{ type: "tool_result", tool_use_id: "toolu_c", content: "async_launched agentId: aC" }] } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "toolu_m", content: "Coder is on it.\nagentId: aM" }] } },
    { type: "result", subtype: "success", is_error: false, user_message_uuid: "{{USER_UUID}}" },
  ].map((l) => JSON.stringify(l)).join("\n"));
  return path;
}

describe("pause rule with nested background workers", () => {
  test("a Workspace chat is not reaped while a nested background worker runs; it is once that worker's window has passed", async () => {
    const clock = { t: T0 };
    let turnEnded = false;
    const r = new ManagerRegistry({
      claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }),
      env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: fixture() },
      onEvent: (e) => void (e.type === "ev" && (e.ev as UiEvent).type === "turn_end" && (turnEnded = true)), now: () => new Date(clock.t),
      settings: MANAGERS_DEFAULTS, loadSnapshot: () => null, save: () => undefined, log: () => undefined, findTranscript: () => null,
    });
    regs.push(r);
    const dir = join(home.home, "proj");
    mkdirSync(dir, { recursive: true });
    const m = await r.start({ cwd: realpathSync(dir), prompt: "delegate", workspace: true });
    for (const end = Date.now() + 5000; !turnEnded; await Bun.sleep(10)) if (Date.now() > end) throw new Error("no turn_end");
    expect(r.workerList(m.id)).toMatchObject([{ type: "manager", status: "completed" }, { type: "coder", status: "running", parentToolUseId: "toolu_m" }]);
    clock.t = T0 + (MANAGERS_DEFAULTS.workspaceIdleStopMin + 1) * MIN;
    expect(await r.reapTick()).toEqual([]);
    clock.t = T0 + workerBusyMaxMs(MANAGERS_DEFAULTS);
    expect(await r.reapTick()).toEqual([m.id]);
  });
});

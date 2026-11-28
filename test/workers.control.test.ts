import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { renderAuditLine, type ApprovalAuditLine } from "../src/host/approvals.audit.ts";
import { Approvals } from "../src/host/approvals.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { HostArgs, HostEvent } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { workersHandlers } from "../src/host/workers.control.ts";
import { workersUnsafePath, type WorkerRegistry } from "../src/host/workers.registry.ts";
import { useTempHome } from "./test.home.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const SECRET = "SECRET-PROMPT-do-the-thing"; // test-only
const regs: ManagerRegistry[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

type Line = Record<string, unknown>;
const agent = (id: string, type: string): Line => ({
  type: "assistant", parent_tool_use_id: null,
  message: { id: `msg_${id}`, content: [{ type: "tool_use", id, name: "Agent", input: { subagent_type: type, description: `do ${type}`, prompt: SECRET, run_in_background: true } }] },
});
const launched = (id: string, agentId: string): Line => ({
  type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: id, content: `async_launched agentId: ${agentId}` }] },
});
const workerBash = (parent: string, agentId: string, command: string): Line => ({
  type: "assistant", parent_tool_use_id: parent, agent_id: agentId, message: { content: [{ type: "tool_use", id: `bash_${agentId}`, name: "Bash", input: { command } }] },
});
const END: Line = { type: "result", subtype: "success", is_error: false, user_message_uuid: "{{USER_UUID}}" };

/** A first turn launching a safe worker `a1` (coder) and, with `unsafe`, a worker `a2` whose open Bash call runs git. */
function fixture(o: { unsafe?: boolean; endTurn?: boolean; task?: boolean } = {}): string {
  const lines: Line[] = [
    { __cue: "wait_user" },
    { type: "command_lifecycle", command_uuid: "{{USER_UUID}}", state: "started" },
    agent("toolu_1", "coder"), launched("toolu_1", "a1"),
    ...(o.task ? [{ type: "system", subtype: "task_started", task_id: "task-9", tool_use_id: "toolu_1", agent_id: "a1" }] : []),
    ...(o.unsafe ? [agent("toolu_2", "tester"), launched("toolu_2", "a2"), workerBash("toolu_2", "a2", "git push origin main")] : []),
    ...(o.endTurn === false ? [] : [END]),
  ];
  const path = join(home.home, `fixture-${crypto.randomUUID()}.jsonl`);
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n"));
  return path;
}

/** The real CLI (spike W-F2): the ack, then the task's stopped event, read in the same stdout chunk. */
const ackThenStopped = (workers: () => WorkerRegistry) => async (taskId: string) => {
  workers().onEvent({ type: "task", phase: "notification", taskId, agentId: taskId, status: "stopped" });
  return "ack";
};

async function setup(fx: string, stop?: (taskId: string) => Promise<unknown>) {
  let mid = "";
  const workers = () => (reg as unknown as { lastWorkers: Map<string, WorkerRegistry> }).lastWorkers.get(mid)!;
  const stopTask = stop ?? ackThenStopped(workers);
  const events: HostEvent[] = [];
  const audits: ApprovalAuditLine[] = [];
  const sent: string[] = [];
  const children: ChatProcess[] = [];
  const reg = new ManagerRegistry({
    claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }),
    env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: fx }, onEvent: (e) => events.push(e),
    settings: MANAGERS_DEFAULTS, loadSnapshot: () => null, save: () => undefined, log: () => undefined, findTranscript: () => null,
    spawn: (cmd, opts) => {
      const child = ChatProcess.spawn(cmd, opts);
      const send = child.send.bind(child);
      child.send = (text, uuid) => (sent.push(text), send(text, uuid));
      child.stopTask = stopTask as ChatProcess["stopTask"];
      children.push(child);
      return child;
    },
  });
  regs.push(reg);
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  const m = await reg.start({ cwd: realpathSync(dir), prompt: "delegate" });
  mid = m.id;
  const evs = () => events.flatMap((e) => (e.type === "ev" ? [e.ev as UiEvent] : []));
  const until = async (ok: () => boolean, what: string) => {
    for (const end = Date.now() + 5000; !ok(); await Bun.sleep(10)) if (Date.now() > end) throw new Error(`no ${what}`);
  };
  await until(() => reg.workerList(m.id).length > 0 && evs().some((e) => e.type === "tool_result"), "worker");
  const h = workersHandlers({ live: (id) => reg.workerControl(id), list: (id) => reg.workerList(id), audit: (l) => (audits.push(l), null) });
  const ctx = {} as HandlerContext;
  const control = (a: Omit<HostArgs<"workers.control">, "managerId" | "by">) => h["workers.control"]({ managerId: m.id, by: "loopback", ...a }, ctx);
  const list = () => h["workers.list"]({ managerId: m.id }, ctx);
  return { reg, m, events, evs, audits, sent, children, until, control, list };
}

const turnEnded = (s: Awaited<ReturnType<typeof setup>>) => s.until(() => s.evs().some((e) => e.type === "turn_end"), "turn_end");
const fails = async (p: unknown) => (await Promise.resolve(p).then(() => null, (e: unknown) => e)) as CliError;

describe("workers.list", () => {
  test("from tool_use/tool_result alone: the Agent call's agent id is the task id", async () => {
    const s = await setup(fixture());
    expect((await s.list()).workers).toMatchObject([{ taskId: "a1", type: "coder", status: "running", by: null, unsafe: false }]);
    expect(s.reg.status(s.m.id).workers.map((w) => w.taskId)).toEqual(["a1"]);
  });

  test("a task_started line gives the CLI task id", async () => {
    const s = await setup(fixture({ task: true }));
    await turnEnded(s);
    expect((await s.list()).workers).toMatchObject([{ taskId: "task-9", agentId: "a1", status: "running" }]);
  });
});

describe("workers.control", () => {
  test("stop: the task's stopped event marks it stopped by the owner; the idle manager is told in a turn", async () => {
    const s = await setup(fixture());
    await turnEnded(s);
    expect(await s.control({ taskId: "a1", action: "stop" })).toEqual({ results: [{ taskId: "a1", outcome: "stopped" }] });
    expect((await s.list()).workers[0]).toMatchObject({ status: "stopped", by: "owner" });
    expect(s.sent.at(-1)).toBe("[claude-manager] The owner stopped worker coder (a1). Don't restart it.");
  });

  test("stop: an ack alone confirms nothing; the worker stays stopping and is drained", async () => {
    const asked: string[] = [];
    const s = await setup(fixture(), async (id) => (asked.push(id), "ack"));
    await turnEnded(s);
    expect(await s.control({ taskId: "a1", action: "stop" })).toEqual({ results: [{ taskId: "a1", outcome: "stopping" }] });
    expect(asked).toEqual(["a1"]);
    expect((await s.list()).workers[0]).toMatchObject({ status: "stopping", by: "owner" });
    expect(JSON.parse(readFileSync(workersUnsafePath(s.m.id), "utf8"))).toEqual({ unsafe: [], drain: [{ id: "a1", why: "stop" }] });
  });

  test("stop during a running turn queues the note for the next send instead of cutting the turn", async () => {
    const s = await setup(fixture({ endTurn: false }));
    await s.control({ taskId: "a1", action: "stop" });
    expect(s.sent).toEqual(["delegate"]);
    expect(s.reg.status(s.m.id).manager.note).toBe("[claude-manager] The owner stopped worker coder (a1). Don't restart it.");
    await s.reg.send(s.m.id, "next", "u-2");
    expect(s.sent.at(-1)).toBe("[claude-manager] The owner stopped worker coder (a1). Don't restart it.\n\nnext");
  });

  test("an error ack falls back to a TaskStop turn for the manager", async () => {
    const s = await setup(fixture(), async () => { throw new Error("chat: stop_task a1 failed: unknown task"); });
    await turnEnded(s);
    expect(await s.control({ taskId: "a1", action: "stop" })).toEqual({ results: [{ taskId: "a1", outcome: "stopping", reason: "via manager" }] });
    expect(s.sent).toEqual(["delegate", "[claude-manager] Owner: run TaskStop a1 now and don't restart it."]);
  });

  test("an unsafe worker is a 409 without force; force stops it", async () => {
    const s = await setup(fixture({ unsafe: true }));
    await s.until(() => s.reg.workerList(s.m.id).some((w) => w.unsafe), "unsafe worker");
    const err = await fails(s.control({ taskId: "a2", action: "stop" }));
    expect(err).toMatchObject({ reason: "conflict" });
    expect(err.message).toContain("unsafe");
    expect(await s.control({ taskId: "a2", action: "stop", force: true })).toMatchObject({ results: [{ taskId: "a2", outcome: "stopped" }] });
  });

  test("pause then resume sends a SendMessage turn to the agent with the brief and marks it running", async () => {
    const s = await setup(fixture());
    await turnEnded(s);
    expect((await s.control({ taskId: "a1", action: "pause" })).results[0]!.outcome).toBe("paused");
    expect((await s.list()).workers[0]).toMatchObject({ status: "paused", by: "owner" });
    expect(await s.control({ taskId: "a1", action: "resume" })).toEqual({ results: [{ taskId: "a1", outcome: "resumed" }] });
    const turn = s.sent.at(-1)!;
    expect(turn).toStartWith("[claude-manager] Owner: SendMessage to a1 to continue: ");
    expect(turn).toContain("check files before redoing anything");
    expect(turn).toContain(SECRET);
    expect((await s.list()).workers[0]).toMatchObject({ status: "running", by: "owner" });
  });

  test("resume of a running worker, or stop of a stopped one, is a 409", async () => {
    const s = await setup(fixture());
    expect(await fails(s.control({ taskId: "a1", action: "resume" }))).toMatchObject({ reason: "conflict" });
    await s.control({ taskId: "a1", action: "stop" });
    expect(await fails(s.control({ taskId: "a1", action: "stop" }))).toMatchObject({ reason: "conflict" });
  });

  test("stop-all skips the unsafe worker and reports each one", async () => {
    const s = await setup(fixture({ unsafe: true }));
    await s.until(() => s.reg.workerList(s.m.id).some((w) => w.unsafe), "unsafe worker");
    const { results } = await s.control({ all: true, action: "stop" });
    expect(results).toMatchObject([{ taskId: "a1", outcome: "stopped" }, { taskId: "a2", outcome: "refused" }]);
    expect(results[1]!.reason).toContain("unsafe");
    expect(s.audits.map((a) => [a.approval_id, a.decision])).toEqual([["a1", "stopped"], ["a2", "refused"]]);
  });

  test("bad args: 400 for taskId with all, neither, or a bad action; 404 for an unknown task", async () => {
    const s = await setup(fixture());
    for (const bad of [{ taskId: "a1", all: true as const, action: "stop" as const }, { action: "stop" as const }, { taskId: "a1", action: "kill" as never }]) {
      expect(await fails(s.control(bad))).toMatchObject({ reason: "invalid" });
    }
    expect(await fails(s.control({ taskId: "nope", action: "stop" }))).toMatchObject({ reason: "not_found" });
  });

  test("a suspended manager is no 501: a stop of its stopped worker is a 409 and its workers still list, stopped", async () => {
    const s = await setup(fixture());
    await s.reg.stop(s.m.id);
    expect(await fails(s.control({ taskId: "a1", action: "stop" }))).toMatchObject({ reason: "conflict", message: "worker a1: worker is stopped, not running" });
    expect((await s.list()).workers[0]).toMatchObject({ taskId: "a1", status: "stopped" });
  });

  test("the audit line has ids only, never the prompt", async () => {
    const s = await setup(fixture());
    await s.control({ taskId: "a1", action: "stop" });
    expect(s.audits).toEqual([expect.objectContaining({ kind: "worker", manager_id: s.m.id, approval_id: "a1", tool: "stop", decision: "stopped", by: "loopback" })]);
    const line = renderAuditLine(s.audits[0]!);
    expect(line).not.toContain(SECRET);
    expect(line).not.toContain("coder");
  });

  test("subscribers never receive a worker's tool input, live or in the snapshot", async () => {
    const s = await setup(fixture({ unsafe: true }));
    await s.until(() => s.evs().some((e) => e.type === "worker" && !!e.toolUses), "worker tool use");
    const all = JSON.stringify([s.events, s.reg.status(s.m.id).events]);
    expect(all).not.toContain("git push");
    expect(s.evs().find((e) => e.type === "worker" && e.toolUses)).toMatchObject({ toolUses: [{ id: "bash_a2", name: "Bash" }] });
  });
});

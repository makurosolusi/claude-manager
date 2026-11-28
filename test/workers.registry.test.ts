import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UiEvent } from "../src/host/chat.events.ts";
import { USER_MESSAGE_MAX_BYTES } from "../src/host/chat.process.ts";
import { WORKER_PROMPT_MAX_BYTES, WORKERS_CARRY_MAX } from "../src/host/workers.carry.ts";
import { WorkerRegistry, workersUnsafePath } from "../src/host/workers.registry.ts";
import type { WorkersFile } from "../src/host/workers.unsafe.ts";

const MID = "11111111-2222-4333-8444-555555555555"; // test-only
const T0 = Date.parse("2026-11-28T10:00:00.000Z"); // test-only

/** `writes` = the unsafe ids of each write (null = removed); `files` = each whole file. */
function reg(o: { transcriptOf?: (id: string) => string | null } = {}) {
  const files: (WorkersFile | null)[] = [];
  const writes: (string[] | null)[] = [];
  const writeUnsafe = (_id: string, f: WorkersFile | null) => void (files.push(f), writes.push(f?.unsafe ?? null));
  const r = new WorkerRegistry({ managerId: MID, now: () => T0, writeUnsafe, transcriptOf: o.transcriptOf ?? (() => null) });
  return { r, files, writes };
}

const agentCall = (id: string, input: Record<string, unknown>): UiEvent => ({ type: "message", msgId: "m", text: "", toolUses: [{ id, name: "Agent", input }] });
const result = (toolUseId: string, preview: string, isError = false): UiEvent => ({ type: "tool_result", toolUseId, isError, preview });
const bash = (parent: string, id: string, command: string): UiEvent => ({ type: "worker", parentToolUseId: parent, kind: "assistant", toolUses: [{ id, name: "Bash", input: { command } }] });
const answered = (parent: string, id: string): UiEvent => ({ type: "worker", parentToolUseId: parent, kind: "user", toolResults: [id] });
const BG = { subagent_type: "Explore", description: "Check the repo", prompt: "Run git status.", run_in_background: true };

describe("WorkerRegistry", () => {
  test("a background Agent: running after async_launched, completed on task_notification", () => {
    const { r } = reg();
    r.onEvent(agentCall("toolu_a1", BG));
    r.onEvent(result("toolu_a1", "Async agent launched successfully.\nagentId: agent1"));
    expect(r.list()).toEqual([{
      taskId: "agent1", agentId: "agent1", type: "Explore", description: "Check the repo", status: "running", by: null,
      startedAt: "2026-11-28T10:00:00.000Z", lastTool: null, unsafe: false, transcriptPath: null,
    }]);
    r.onEvent({ type: "task", phase: "started", taskId: "task-9", toolUseId: "toolu_a1", agentId: "agent1" });
    r.onEvent({ type: "task", phase: "progress", taskId: "task-9", summary: "working" });
    expect(r.find("agent1")).toMatchObject({ taskId: "task-9", status: "running" });
    r.onEvent({ type: "task", phase: "notification", taskId: "task-9", toolUseId: "toolu_a1", status: "completed" });
    expect(r.find("toolu_a1")?.status).toBe("completed");
  });

  test("fallback without task events: a foreground Agent completes on its tool_result, which gives the agentId", () => {
    const { r } = reg();
    r.onEvent(agentCall("toolu_f1", { description: "Plan", prompt: "Plan it" }));
    expect(r.find("toolu_f1")).toMatchObject({ taskId: "toolu_f1", type: "general-purpose", status: "running" });
    r.onEvent(result("toolu_f1", "Here is the plan.\nagentId: agent7 (use it to resume)"));
    expect(r.find("agent7")).toMatchObject({ taskId: "agent7", agentId: "agent7", status: "completed" });
  });

  test("fallback: an error tool_result fails it; async_launched text alone keeps a worker running", () => {
    const { r } = reg();
    r.onEvent(agentCall("toolu_x", { prompt: "a" }));
    r.onEvent(result("toolu_x", "status: async_launched agentId: ax"));
    expect(r.find("ax")?.status).toBe("running");
    r.onEvent(agentCall("toolu_y", { prompt: "b" }));
    r.onEvent(result("toolu_y", "boom", true));
    expect(r.find("toolu_y")?.status).toBe("failed");
  });

  test("an unknown task (a background shell) and a non-Agent tool are ignored", () => {
    const { r } = reg();
    r.onEvent({ type: "message", msgId: "m", text: "", toolUses: [{ id: "b1", name: "Bash", input: { command: "sleep 1" } }] });
    r.onEvent({ type: "task", phase: "started", taskId: "shell1", toolUseId: "b1" });
    expect(r.list()).toEqual([]);
  });

  test("unsafe on an open git Bash, cleared on its tool_result; the unsafe file follows the set", () => {
    const { r, writes } = reg();
    r.onEvent(agentCall("toolu_a1", BG));
    r.onEvent(result("toolu_a1", "agentId: agent1"));
    r.onEvent(bash("toolu_a1", "w1", "ls"));
    expect(r.unsafeIds()).toEqual([]);
    expect(writes).toEqual([]); // no change, no write
    r.onEvent(bash("toolu_a1", "w2", "git commit -m x"));
    expect(r.find("agent1")).toMatchObject({ unsafe: true, lastTool: "Bash" });
    expect(r.unsafeIds()).toEqual(["agent1", "toolu_a1"]); // every id TaskStop could name
    r.onEvent({ type: "worker", parentToolUseId: "toolu_a1", kind: "assistant", toolUses: [{ id: "w3", name: "Read", input: {} }] });
    expect(r.find("agent1")).toMatchObject({ unsafe: true, lastTool: "Read" }); // the open Bash is still unanswered
    r.onEvent(answered("toolu_a1", "w1")); // an older call: no change
    expect(r.unsafeIds()).toEqual(["agent1", "toolu_a1"]);
    r.onEvent(answered("toolu_a1", "w2"));
    expect(r.find("agent1")?.unsafe).toBe(false);
    expect(writes).toEqual([["agent1", "toolu_a1"], []]);
    r.dispose();
    expect(writes.at(-1)).toBeNull();
  });

  test("markControlled pauses, resumes and stops; a stop clears unsafe and a late CLI report doesn't override it", () => {
    const { r, writes } = reg();
    r.onEvent(agentCall("toolu_a1", BG));
    r.onEvent({ type: "task", phase: "started", taskId: "agent1", toolUseId: "toolu_a1", agentId: "agent1" });
    r.onEvent(bash("toolu_a1", "w1", "git push"));
    expect(r.markControlled("agent1", "paused", "owner")).toBe(true);
    expect(r.find("agent1")).toMatchObject({ status: "paused", by: "owner", unsafe: true });
    expect(r.markControlled("agent1", "running", "manager")).toBe(true);
    expect(r.markControlled("agent1", "stopped", "manager")).toBe(true);
    expect(r.find("agent1")).toMatchObject({ status: "stopped", by: "manager", unsafe: false });
    r.onEvent({ type: "task", phase: "notification", taskId: "agent1", status: "completed" });
    expect(r.find("agent1")?.status).toBe("stopped");
    expect(r.markControlled("nope", "stopped", "owner")).toBe(false);
    expect(writes).toEqual([["agent1", "toolu_a1"], []]);
  });

  test("markAllStopped stops every unfinished worker and leaves finished ones", () => {
    const { r, writes } = reg();
    r.onEvent(agentCall("a", BG));
    r.onEvent(agentCall("b", BG));
    r.onEvent(agentCall("c", { prompt: "x" }));
    r.onEvent(result("c", "done"));
    r.onEvent(bash("a", "w1", "git status"));
    r.markControlled("b", "paused", "owner");
    expect(r.markAllStopped("host restart")).toBe(2);
    expect(r.list().map((w) => [w.status, w.by])).toEqual([["stopped", "host"], ["stopped", "host"], ["completed", null]]);
    expect(writes).toEqual([["a"], []]);
  });

  test("carryFrom keeps the newest WORKERS_CARRY_MAX resumable workers, not resumed, completed or CLI-stopped ones", () => {
    const { r: prev } = reg();
    const n = WORKERS_CARRY_MAX + 5;
    for (let i = 0; i < n; i++) prev.onEvent(agentCall(`w${i}`, BG));
    prev.onEvent(agentCall("done", BG));
    prev.onEvent({ type: "task", phase: "notification", taskId: "done", toolUseId: "done", status: "completed" });
    prev.onEvent(agentCall("cli", BG));
    prev.onEvent({ type: "task", phase: "notification", taskId: "cli", toolUseId: "cli", status: "stopped" });
    prev.markControlled(`w${n - 1}`, "paused", "owner");
    prev.markControlled(`w${n - 1}`, "running", "owner"); // resumed: a later host stop must not offer it again
    prev.markAllStopped("reaped");
    const { r } = reg();
    r.carryFrom(prev);
    const ids = Array.from({ length: n - 1 }, (_, i) => `w${i}`).slice(-WORKERS_CARRY_MAX);
    expect(r.list().map((w) => w.taskId)).toEqual(ids);
    expect(r.list().every((w) => w.status === "stopped" && w.by === "host")).toBe(true);
    expect(r.brief(ids[0]!)).toMatchObject({ type: "Explore", prompt: "Run git status." });
  });

  test("the unsafe file lists the task, agent and tool_use id of an unsafe worker", () => {
    const { r, writes } = reg();
    r.onEvent(agentCall("toolu_a1", BG));
    r.onEvent({ type: "task", phase: "started", taskId: "task-9", toolUseId: "toolu_a1", agentId: "agent1" });
    r.onEvent(bash("toolu_a1", "w1", "git push"));
    expect(writes).toEqual([["task-9", "agent1", "toolu_a1"]]);
  });

  test("stopping keeps unsafe tracking and drains until a TaskStop result confirms it; a failed TaskStop leaves it stopping", () => {
    const s = reg();
    const { r } = s;
    r.onEvent(agentCall("toolu_a1", BG));
    r.onEvent(result("toolu_a1", "async_launched agentId: agent1"));
    r.onEvent(bash("toolu_a1", "w1", "git push"));
    r.markControlled("agent1", "stopping", "owner", "paused");
    expect(r.find("agent1")).toMatchObject({ status: "stopping", by: "owner", unsafe: true });
    const taskStop = (id: string): UiEvent => ({ type: "message", msgId: "m", text: "", toolUses: [{ id, name: "TaskStop", input: { task_id: "agent1" } }] });
    r.onEvent(taskStop("ts1"));
    r.onEvent(result("ts1", "denied", true));
    expect(r.find("agent1")?.status).toBe("stopping");
    r.onEvent(taskStop("ts2"));
    r.onEvent(result("ts2", "stopped"));
    expect(r.find("agent1")).toMatchObject({ status: "paused", unsafe: false });
    expect(s.files).toEqual([
      { unsafe: ["agent1", "toolu_a1"] }, { unsafe: ["agent1", "toolu_a1"], drain: [{ id: "agent1", why: "pause" }] }, { unsafe: [] },
    ]);
  });

  test("a task event with a new runId reopens a stopped worker as running (SendMessage revival)", () => {
    const { r } = reg();
    r.onEvent(agentCall("toolu_a1", BG));
    r.onEvent({ type: "task", phase: "started", taskId: "a1", toolUseId: "toolu_a1", agentId: "a1", runId: "run-1" });
    r.markControlled("a1", "stopping", "owner");
    r.onEvent({ type: "task", phase: "notification", taskId: "a1", runId: "run-1", status: "stopped" });
    expect(r.find("a1")).toMatchObject({ status: "stopped", by: "owner" });
    r.onEvent({ type: "task", phase: "progress", taskId: "a1", runId: "run-1" }); // same run: stays stopped
    expect(r.find("a1")?.status).toBe("stopped");
    r.markControlled("a1", "running", "owner"); // the resume turn
    r.markAllStopped("crash"); // ...that never ran; a fresh run of it still reopens
    r.onEvent({ type: "task", phase: "started", taskId: "a1", runId: "run-2" });
    expect(r.find("a1")?.status).toBe("running");
    r.onEvent({ type: "task", phase: "notification", taskId: "a1", runId: "run-2", status: "completed" });
    expect(r.find("a1")?.status).toBe("completed");
  });

  test("a first runId on a late report doesn't reopen an ended worker", () => {
    const { r } = reg();
    r.onEvent(agentCall("toolu_a1", BG));
    r.markControlled("toolu_a1", "stopped", "owner");
    r.onEvent({ type: "task", phase: "notification", taskId: "a1", toolUseId: "toolu_a1", runId: "run-1", status: "completed" });
    expect(r.find("a1")?.status).toBe("stopped");
  });

  test("exportCarried/importCarried keep resumable workers with their brief, capped, and skip known ones", () => {
    const { r: prev } = reg();
    for (let i = 0; i < WORKERS_CARRY_MAX + 2; i++) prev.onEvent(agentCall(`w${i}`, { ...BG, prompt: `brief ${i}` }));
    prev.markAllStopped("reaped");
    const carried = prev.exportCarried();
    expect(carried).toHaveLength(WORKERS_CARRY_MAX);
    expect(carried[0]).toMatchObject({ view: { taskId: "w2", status: "stopped", by: "host" }, brief: { type: "Explore", prompt: "brief 2" } });
    const { r } = reg();
    r.onEvent(agentCall("w2", BG));
    r.importCarried([...carried, { ...carried[0]!, view: { ...carried[0]!.view, taskId: "cli", by: null } }]);
    expect(r.list()).toHaveLength(WORKERS_CARRY_MAX); // w2 known already, the CLI-stopped one isn't resumable
    expect(r.brief("w3")?.prompt).toBe("brief 3");
    expect(r.find("w2")?.status).toBe("running");
  });

  test("stopping becomes stopped on a CLI stopped task event", () => {
    const { r } = reg();
    r.onEvent(agentCall("toolu_a1", BG));
    r.onEvent({ type: "task", phase: "started", taskId: "task-9", toolUseId: "toolu_a1" });
    r.markControlled("task-9", "stopping", "owner");
    r.onEvent({ type: "task", phase: "progress", taskId: "task-9", summary: "still going" });
    expect(r.find("task-9")?.status).toBe("stopping");
    r.onEvent({ type: "task", phase: "notification", taskId: "task-9", status: "stopped" });
    expect(r.find("task-9")).toMatchObject({ status: "stopped", by: "owner" });
  });

  describe("stopping timeout", () => {
    /** Fake timers: `fire()` runs the oldest pending one. */
    function timed(retry: () => Promise<unknown>) {
      const pending = new Map<number, () => void>();
      let n = 0;
      const calls: string[] = [];
      const r = new WorkerRegistry({
        managerId: MID, now: () => T0, writeUnsafe: () => undefined, transcriptOf: () => null, log: () => undefined,
        retryStop: async (id) => (calls.push(id), retry()),
        setTimer: (fn) => (pending.set(++n, fn), n),
        clearTimer: (h) => void pending.delete(h as number),
      });
      r.onEvent(agentCall("toolu_a1", BG));
      r.onEvent({ type: "task", phase: "started", taskId: "task-9", toolUseId: "toolu_a1" });
      r.markControlled("task-9", "stopping", "owner");
      const fire = async () => {
        const [k, fn] = [...pending][0]!;
        pending.delete(k);
        fn();
        await Promise.resolve();
        await Promise.resolve();
      };
      return { r, pending, calls, fire };
    }

    test("timeout retries stop_task once, then goes back to running with a note", async () => {
      const t = timed(() => Promise.reject(new Error("no ack")));
      await t.fire();
      expect(t.calls).toEqual(["task-9"]);
      expect(t.r.find("task-9")?.status).toBe("stopping");
      await t.fire();
      expect(t.calls).toEqual(["task-9"]);
      expect(t.r.find("task-9")).toMatchObject({ status: "running", lastNote: "stop not confirmed by the manager" });
      expect(t.pending.size).toBe(0);
    });

    test("an acked retry confirms nothing (the CLI acks unknown ids): retry, then revert", async () => {
      const t = timed(async () => "ack");
      await t.fire();
      expect(t.calls).toEqual(["task-9"]);
      expect(t.r.find("task-9")?.status).toBe("stopping");
      await t.fire();
      expect(t.r.find("task-9")).toMatchObject({ status: "running", lastNote: "stop not confirmed by the manager" });
      expect(t.pending.size).toBe(0);
    });

    test("a stopped task event after the retry still confirms it", async () => {
      const t = timed(async () => "ack");
      await t.fire();
      t.r.onEvent({ type: "task", phase: "notification", taskId: "task-9", status: "stopped" });
      expect(t.r.find("task-9")).toMatchObject({ status: "stopped", by: "owner" });
      expect(t.pending.size).toBe(0);
    });

    test("a confirmation before the timeout keeps it stopped and clears the timer", async () => {
      const t = timed(async () => "ack");
      t.r.onEvent({ type: "task", phase: "notification", taskId: "task-9", status: "stopped" });
      expect(t.pending.size).toBe(0);
      expect(t.r.find("task-9")?.status).toBe("stopped");
      expect(t.calls).toEqual([]);
    });

    test("a new Stop (back to stopping) re-arms; the note clears", async () => {
      const t = timed(() => Promise.reject(new Error("no ack")));
      await t.fire();
      await t.fire();
      t.r.markControlled("task-9", "stopping", "owner");
      expect(t.r.find("task-9")).not.toHaveProperty("lastNote");
      expect(t.pending.size).toBe(1);
    });

    test("dispose clears the timers", () => {
      const t = timed(async () => "ack");
      expect(t.pending.size).toBe(1);
      t.r.dispose();
      expect(t.pending.size).toBe(0);
    });
  });

  test("busy: only a confirmed running worker, and only within maxMs of its last task or worker event", () => {
    let now = T0;
    const r = new WorkerRegistry({ managerId: MID, now: () => now, writeUnsafe: () => undefined, transcriptOf: () => null });
    r.onEvent(agentCall("toolu_a1", BG));
    r.onEvent(result("toolu_a1", "async_launched agentId: agent1"));
    expect(r.busy(now, 1000)).toBe(false); // async_launched alone proves nothing
    r.onEvent(bash("toolu_a1", "w1", "sleep 600"));
    now += 999;
    expect(r.busy(now, 1000)).toBe(true);
    now += 1;
    expect(r.busy(now, 1000)).toBe(false);
    r.onEvent({ type: "task", phase: "progress", taskId: "agent1", agentId: "agent1" });
    expect(r.busy(now, 1000)).toBe(true);
    r.markAllStopped("test");
    expect(r.busy(now, 1000)).toBe(false);
  });

  test("brief returns type, description and a prompt capped below the user message limit", () => {
    const { r } = reg();
    expect(WORKER_PROMPT_MAX_BYTES).toBeLessThan(USER_MESSAGE_MAX_BYTES);
    r.onEvent(agentCall("a", { ...BG, prompt: "é".repeat(WORKER_PROMPT_MAX_BYTES) }));
    const b = r.brief("a")!;
    expect(b.type).toBe("Explore");
    expect(b.description).toBe("Check the repo");
    expect(Buffer.byteLength(b.prompt)).toBe(WORKER_PROMPT_MAX_BYTES); // 2-byte chars, none split
    expect(r.brief("missing")).toBeNull();
    r.onEvent(agentCall("s", { prompt: "short" }));
    expect(r.brief("s")?.prompt).toBe("short");
  });

  test("transcriptPath points at the subagent file next to the manager transcript once it exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-workers-"));
    try {
      const main = join(dir, `${MID}.jsonl`);
      const { r } = reg({ transcriptOf: (id) => (id === MID ? main : null) });
      r.onEvent(agentCall("a", BG));
      r.onEvent(result("a", "agentId: agent1"));
      expect(r.find("agent1")?.transcriptPath).toBeNull();
      const sub = join(dir, MID, "subagents", "agent-agent1.jsonl");
      mkdirSync(join(dir, MID, "subagents"), { recursive: true });
      writeFileSync(sub, "");
      expect(r.find("agent1")?.transcriptPath).toBe(sub);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an agentId that is not a plain id is never used for a path", () => {
    const { r } = reg({ transcriptOf: () => "/x/y.jsonl" });
    r.onEvent(agentCall("a", BG));
    r.onEvent({ type: "task", phase: "started", taskId: "t", toolUseId: "a", agentId: "../../etc" });
    expect(r.find("t")?.agentId).toBeNull();
  });

  test("rejects a manager id that is not a plain id", () => {
    expect(() => new WorkerRegistry({ managerId: "../x", now: Date.now })).toThrow("invalid manager id");
  });
});

describe("WorkerRegistry unsafe file on disk", () => {
  const home = mkdtempSync(join(tmpdir(), "cm-home-"));
  const prev = process.env.CLAUDE_MANAGER_HOME;
  beforeAll(() => (process.env.CLAUDE_MANAGER_HOME = home));
  afterAll(() => {
    if (prev === undefined) delete process.env.CLAUDE_MANAGER_HOME;
    else process.env.CLAUDE_MANAGER_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  });

  test("written atomically with 0700 dir and 0600 file, removed on dispose", () => {
    const r = new WorkerRegistry({ managerId: MID, now: () => T0, transcriptOf: () => null });
    const path = workersUnsafePath(MID);
    expect(path).toBe(join(home, "host", "workers", `${MID}.json`));
    r.onEvent(agentCall("a", BG));
    expect(existsSync(path)).toBe(false);
    r.onEvent(bash("a", "w1", "git reset --hard"));
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ unsafe: ["a"] });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, "host", "workers")).mode & 0o777).toBe(0o700);
    r.onEvent(answered("a", "w1"));
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ unsafe: [] });
    r.dispose();
    expect(existsSync(path)).toBe(false);
    r.dispose(); // idempotent
  });

  test("the drain schema: stopping workers by agent id with why, dropped once confirmed", () => {
    const r = new WorkerRegistry({ managerId: MID, now: () => T0, transcriptOf: () => null });
    const path = workersUnsafePath(MID);
    r.onEvent(agentCall("toolu_1", BG));
    r.onEvent(result("toolu_1", "async_launched agentId: ag1"));
    r.onEvent(agentCall("toolu_2", BG));
    r.onEvent({ type: "task", phase: "started", taskId: "ag2", toolUseId: "toolu_2", agentId: "ag2" });
    r.markControlled("ag1", "stopping", "owner", "paused");
    r.markControlled("ag2", "stopping", "owner");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ unsafe: [], drain: [{ id: "ag1", why: "pause" }, { id: "ag2", why: "stop" }] });
    r.onEvent({ type: "task", phase: "notification", taskId: "ag2", status: "stopped" });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ unsafe: [], drain: [{ id: "ag1", why: "pause" }] });
    r.dispose();
  });
});

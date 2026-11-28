import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UiEvent } from "../src/host/chat.events.ts";
import { USER_MESSAGE_MAX_BYTES } from "../src/host/chat.process.ts";
import { WORKER_PROMPT_MAX_BYTES, WorkerRegistry, workersUnsafePath } from "../src/host/workers.registry.ts";

const MID = "11111111-2222-4333-8444-555555555555"; // test-only
const T0 = Date.parse("2026-11-28T10:00:00.000Z"); // test-only

type Writes = (string[] | null)[];
function reg(o: { transcriptOf?: (id: string) => string | null } = {}) {
  const writes: Writes = [];
  const r = new WorkerRegistry({ managerId: MID, now: () => T0, writeUnsafe: (_id, ids) => writes.push(ids), transcriptOf: o.transcriptOf ?? (() => null) });
  return { r, writes };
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
    expect(r.unsafeIds()).toEqual(["agent1"]);
    r.onEvent({ type: "worker", parentToolUseId: "toolu_a1", kind: "assistant", toolUses: [{ id: "w3", name: "Read", input: {} }] });
    expect(r.find("agent1")).toMatchObject({ unsafe: true, lastTool: "Read" }); // the open Bash is still unanswered
    r.onEvent(answered("toolu_a1", "w1")); // an older call: no change
    expect(r.unsafeIds()).toEqual(["agent1"]);
    r.onEvent(answered("toolu_a1", "w2"));
    expect(r.find("agent1")?.unsafe).toBe(false);
    expect(writes).toEqual([["agent1"], []]);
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
    expect(writes).toEqual([["agent1"], []]);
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
    expect(r.list().map((w) => w.status)).toEqual(["stopped", "stopped", "completed"]);
    expect(writes).toEqual([["a"], []]);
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
});

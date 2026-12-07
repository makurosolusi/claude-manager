import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { USER_MESSAGE_MAX_BYTES } from "../src/host/chat.process.ts";
import { WORKER_PROMPT_MAX_BYTES } from "../src/host/workers.carry.ts";
import { WorkerRegistry, workersUnsafePath } from "../src/host/workers.registry.ts";
import { agentCall, answered, bash, BG, MID, reg, result, T0 } from "./workers.registry.fixture.ts";
import { expectMode } from "./test.platform.ts";

describe("WorkerRegistry", () => {
  test("busy: a running worker within maxMs of its launch or its last task or worker event", () => {
    let now = T0;
    const r = new WorkerRegistry({ managerId: MID, now: () => now, writeUnsafe: () => undefined, transcriptOf: () => null });
    r.onEvent(agentCall("toolu_a1", BG));
    r.onEvent(result("toolu_a1", "async_launched agentId: agent1"));
    expect(r.busy(now, 1000)).toBe(true); // a background launch runs before any task event arrives
    now += 1000;
    expect(r.busy(now, 1000)).toBe(false); // a launch that never reports stops counting after maxMs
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
    expectMode(path, 0o600);
    expectMode(join(home, "host", "workers"), 0o700);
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
